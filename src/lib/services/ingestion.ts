import { eq, inArray, sql } from "drizzle-orm";
import { schema } from "@/lib/db";
import type { CoverageBase, NormalizedEvent } from "@/lib/domain/types";
import { getProviderSet } from "@/lib/providers/registry";
import type { Db } from "./runtime";

export interface IngestResult {
  address: string;
  known: boolean;
  providerSource: "synthetic" | "live";
  transactionsFetched: number;
  signaturesNew: number;
  eventsStored: number;
  eventsNew: number;
  coverage: CoverageBase;
  notes: string[];
}

/**
 * Idempotent wallet history ingestion:
 *  - fetches raw transactions from the active history provider (paginated provider-side)
 *  - stores raw transactions + wallet signature index (unique constraints prevent duplicates)
 *  - parses each raw transaction into canonical wallet-scoped events and inserts with
 *    ON CONFLICT DO NOTHING on (chain, signature, event_index, wallet)
 *  - stores provider coverage metadata used by analytics confidence
 */
export async function ingestWalletHistory(
  db: Db,
  address: string,
  options: { maxSignatures?: number } = {},
): Promise<IngestResult> {
  const providers = await getProviderSet();
  const envMax = Number(process.env.MAX_SIGNATURES_PER_SCAN ?? 500);
  const maxSignatures = Math.max(1, Math.min(options.maxSignatures ?? (Number.isFinite(envMax) ? envMax : 500), 2000));
  const res = await providers.history.fetchWalletHistory(address, { maxSignatures });
  const source = providers.source;

  const existing = await db.select().from(schema.solanaWallets).where(eq(schema.solanaWallets.address, address)).limit(1);
  const prior = existing[0];

  // Resolve entity metadata: provider entity info, then deterministic Solana entity resolution.
  const { resolveNonWalletEntity } = await import("@/lib/solana/address");
  const knownEntity = resolveNonWalletEntity(address);
  const label = res.entity?.label ?? prior?.label ?? knownEntity?.name ?? null;
  const entityType = res.entity?.entityType ?? prior?.entityType ?? (knownEntity ? knownEntity.kind : "wallet");
  const description = res.entity?.description ?? prior?.description ?? (knownEntity ? `Known Solana ${knownEntity.kind}: ${knownEntity.name}.` : null);
  const blockTimes = res.transactions.map((t) => t.blockTime).filter((t) => t > 0);
  const firstObserved = blockTimes.length > 0 ? Math.min(...blockTimes) : (prior?.firstObservedTs ?? null);
  const lastObserved = blockTimes.length > 0 ? Math.max(...blockTimes) : (prior?.lastObservedTs ?? null);

  await db
    .insert(schema.solanaWallets)
    .values({
      address,
      label,
      entityType,
      description,
      dataSource: source,
      firstObservedTs: firstObserved,
      lastObservedTs: lastObserved,
      inFixture: source === "synthetic",
    })
    .onConflictDoUpdate({
      target: schema.solanaWallets.address,
      set: {
        label,
        entityType,
        description,
        dataSource: source,
        firstObservedTs: firstObserved,
        lastObservedTs: lastObserved,
        inFixture: source === "synthetic",
        updatedAt: new Date(),
      },
    });

  if (!res.known || res.transactions.length === 0) {
    await db
      .insert(schema.dataCoverage)
      .values({ wallet: address, coverage: res.coverage as unknown as Record<string, unknown>, updatedAt: new Date() })
      .onConflictDoUpdate({
        target: schema.dataCoverage.wallet,
        set: { coverage: res.coverage as unknown as Record<string, unknown>, updatedAt: new Date() },
      });
    return {
      address,
      known: res.known,
      providerSource: source,
      transactionsFetched: 0,
      signaturesNew: 0,
      eventsStored: 0,
      eventsNew: 0,
      coverage: res.coverage,
      notes: res.coverage.notes,
    };
  }

  let signaturesNew = 0;
  let eventsStored = 0;
  let eventsNew = 0;
  const parsedEvents: NormalizedEvent[] = [];

  for (const tx of res.transactions) {
    const rawInsert = await db
      .insert(schema.rawTransactions)
      .values({
        chain: "solana",
        signature: tx.signature,
        slot: tx.slot,
        blockTime: tx.blockTime,
        source: source === "synthetic" ? "synthetic" : tx.source,
        payload: tx.payload as Record<string, unknown>,
      })
      .onConflictDoNothing({ target: [schema.rawTransactions.chain, schema.rawTransactions.signature] })
      .returning({ id: schema.rawTransactions.id });
    if (rawInsert.length > 0) signaturesNew += 1;

    await db
      .insert(schema.walletSignatures)
      .values({ chain: "solana", wallet: address, signature: tx.signature, slot: tx.slot, blockTime: tx.blockTime, source: source })
      .onConflictDoNothing();

    const events = providers.parser.parse(tx, address);
    for (const e of events) {
      eventsStored += 1;
      parsedEvents.push(e);
      const inserted = await db
        .insert(schema.transactionEvents)
        .values({
          chain: e.chain,
          signature: e.signature,
          eventIndex: e.eventIndex,
          wallet: e.wallet,
          type: e.type,
          mint: e.mint,
          tokenAmountRaw: e.tokenAmountRaw,
          tokenDecimals: e.tokenDecimals,
          solLamports: e.solLamports,
          feeLamports: e.feeLamports,
          priorityFeeLamports: e.priorityFeeLamports,
          solPriceUsd: e.solPriceUsd,
          priceUsd: e.priceUsd,
          dex: e.dex,
          pool: e.pool,
          counterparty: e.counterparty,
          slot: e.slot,
          blockTime: e.blockTime,
          source: e.source,
          confidence: e.confidence,
        })
        .onConflictDoNothing({
          target: [
            schema.transactionEvents.chain,
            schema.transactionEvents.signature,
            schema.transactionEvents.eventIndex,
            schema.transactionEvents.wallet,
          ],
        })
        .returning({ id: schema.transactionEvents.id });
      if (inserted.length > 0) eventsNew += 1;
    }
  }

  // Token metadata for any newly seen mints (provider lookup; never fabricated).
  const mints = [...new Set(parsedEvents.map((e) => e.mint).filter((m): m is string => Boolean(m)))];
  if (mints.length > 0) {
    const existingTokens = await db.select({ mint: schema.tokenMints.mint }).from(schema.tokenMints).where(inArray(schema.tokenMints.mint, mints));
    const knownMints = new Set(existingTokens.map((t) => t.mint));
    const firstEventByMint = new Map<string, NormalizedEvent>();
    for (const e of parsedEvents) {
      if (e.mint && !firstEventByMint.has(e.mint)) firstEventByMint.set(e.mint, e);
    }
    for (const mint of mints) {
      if (knownMints.has(mint)) continue;
      const meta = await providers.market.getTokenMeta(mint).catch(() => null);
      if (!meta) continue;
      const firstEvent = firstEventByMint.get(mint);
      await db
        .insert(schema.tokenMints)
        .values({
          mint,
          symbol: meta.symbol,
          name: meta.name,
          decimals: meta.decimals,
          launchTime: meta.launchTime,
          poolReadyTime: meta.launchTime,
          deployer: meta.deployer,
          dex: firstEvent?.dex ?? null,
          riskNotes: meta.riskNotes ?? [],
          source: meta.source,
        })
        .onConflictDoNothing({ target: schema.tokenMints.mint });
      knownMints.add(mint);
    }
  }

  await db
    .insert(schema.dataCoverage)
    .values({ wallet: address, coverage: res.coverage as unknown as Record<string, unknown>, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: schema.dataCoverage.wallet,
      set: { coverage: res.coverage as unknown as Record<string, unknown>, updatedAt: new Date() },
    });

  return {
    address,
    known: true,
    providerSource: source,
    transactionsFetched: res.transactions.length,
    signaturesNew,
    eventsStored,
    eventsNew,
    coverage: res.coverage,
    notes: res.coverage.notes,
  };
}

export async function countWalletSignatures(db: Db, wallet: string): Promise<number> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(schema.walletSignatures)
    .where(eq(schema.walletSignatures.wallet, wallet));
  return Number(rows[0]?.count ?? 0);
}
