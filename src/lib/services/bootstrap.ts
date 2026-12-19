import { eq, sql } from "drizzle-orm";
import { getDb, schema, type Database } from "@/lib/db";
import { getDataSourceStatus } from "@/lib/providers/registry";
import { getSyntheticWorld } from "@/lib/providers/synthetic/world";
import { seedFormulaAndProfiles } from "./profiles";
import { ensureSyntheticWorldConfigured, META_BOOTSTRAP_VERSION, META_SYNTHETIC_EPOCH, readMeta, writeMeta } from "./runtime";
import { rebuildGraphAndClusters } from "./graph";
import { refreshAllWallets } from "./analytics";

/** Bump when fixture seeding logic changes so existing local databases are re-seeded. */
export const BOOTSTRAP_VERSION = 1;

export interface BootstrapResult {
  dataSource: "synthetic" | "live";
  epoch: number | null;
  seededSynthetic: boolean;
  graphRebuilt: boolean;
  walletsScored: number;
  events: number;
  durationMs: number;
}

async function chunkedInsert<T>(rows: T[], size: number, insert: (chunk: T[]) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < rows.length; i += size) {
    await insert(rows.slice(i, i + size));
  }
}

/**
 * Seed the deterministic synthetic fixture into the database. All inserts are idempotent
 * (ON CONFLICT DO NOTHING) so re-running never duplicates rows.
 */
async function seedSyntheticWorld(db: Database): Promise<void> {
  const world = getSyntheticWorld();
  const now = world.anchor;

  // Tokens
  await chunkedInsert(world.tokens, 50, (chunk) =>
    db
      .insert(schema.tokenMints)
      .values(
        chunk.map((t) => ({
          mint: t.mint,
          symbol: t.symbol,
          name: t.name,
          decimals: t.decimals,
          launchTime: t.launchTime,
          poolReadyTime: t.poolReadyTime,
          rugTime: t.rug?.ts ?? null,
          deployer: t.deployer,
          dex: t.dex,
          riskNotes: t.riskNotes,
          source: "synthetic",
        })),
      )
      .onConflictDoNothing({ target: schema.tokenMints.mint }),
  );

  // Wallets
  const walletRows = world.wallets.map((w) => {
    const events = world.eventsByWallet.get(w.address) ?? [];
    const first = events.length > 0 ? Math.min(...events.map((e) => e.blockTime)) : null;
    const last = events.length > 0 ? Math.max(...events.map((e) => e.blockTime)) : null;
    return {
      address: w.address,
      label: w.label,
      entityType: w.role === "funding_source" ? "funding_source" : "wallet",
      description: w.description,
      dataSource: "synthetic",
      firstObservedTs: first,
      lastObservedTs: last,
      inFixture: true,
    };
  });
  await chunkedInsert(walletRows, 100, (chunk) =>
    db.insert(schema.solanaWallets).values(chunk).onConflictDoNothing({ target: schema.solanaWallets.address }),
  );

  // Raw transactions keyed by signature, with canonical wallet-scoped events for reproducibility.
  const bySig = new Map<string, { slot: number; blockTime: number; events: typeof world.events }>();
  for (const e of world.events) {
    const existing = bySig.get(e.signature);
    if (existing) existing.events.push(e);
    else bySig.set(e.signature, { slot: e.slot, blockTime: e.blockTime, events: [e] });
  }
  const rawRows = [...bySig.entries()].map(([signature, v]) => ({
    chain: "solana",
    signature,
    slot: v.slot,
    blockTime: v.blockTime,
    source: "synthetic",
    payload: { synthetic: true, fixture: "alpha-hunter synthetic world", events: v.events } as Record<string, unknown>,
  }));
  await chunkedInsert(rawRows, 100, (chunk) =>
    db
      .insert(schema.rawTransactions)
      .values(chunk)
      .onConflictDoNothing({ target: [schema.rawTransactions.chain, schema.rawTransactions.signature] }),
  );

  // Wallet signature index
  const sigSeen = new Set<string>();
  const sigRows = [];
  for (const e of world.events) {
    const key = `${e.wallet}:${e.signature}`;
    if (sigSeen.has(key)) continue;
    sigSeen.add(key);
    sigRows.push({
      chain: "solana",
      wallet: e.wallet,
      signature: e.signature,
      slot: e.slot,
      blockTime: e.blockTime,
      source: "synthetic",
    });
  }
  await chunkedInsert(sigRows, 200, (chunk) =>
    db.insert(schema.walletSignatures).values(chunk).onConflictDoNothing(),
  );

  // Canonical events
  const eventRows = world.events.map((e) => ({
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
  }));
  await chunkedInsert(eventRows, 150, (chunk) =>
    db
      .insert(schema.transactionEvents)
      .values(chunk)
      .onConflictDoNothing({
        target: [
          schema.transactionEvents.chain,
          schema.transactionEvents.signature,
          schema.transactionEvents.eventIndex,
          schema.transactionEvents.wallet,
        ],
      }),
  );

  // Coverage metadata
  const coverageRows = world.wallets.map((w) => ({
    wallet: w.address,
    coverage: (world.coverageByWallet.get(w.address) ?? {
      source: "synthetic",
      signaturesInspected: 0,
      signatureCoverage: 1,
      firstIndexedTs: null,
      lastIndexedTs: null,
      providerTruncated: false,
      missingRanges: [],
      notes: [],
    }) as unknown as Record<string, unknown>,
    updatedAt: new Date(now * 1000),
  }));
  await chunkedInsert(coverageRows, 100, (chunk) =>
    db
      .insert(schema.dataCoverage)
      .values(chunk)
      .onConflictDoUpdate({ target: schema.dataCoverage.wallet, set: { coverage: sql`excluded.coverage`, updatedAt: sql`excluded.updated_at` } }),
  );
}

async function countRows(db: Database): Promise<{ events: number; scores: number; relationships: number; tokens: number }> {
  const [events, scores, relationships, tokens] = await Promise.all([
    db.select({ c: sql<number>`count(*)::int` }).from(schema.transactionEvents),
    db.select({ c: sql<number>`count(*)::int` }).from(schema.walletScoreSnapshots),
    db.select({ c: sql<number>`count(*)::int` }).from(schema.walletRelationships),
    db.select({ c: sql<number>`count(*)::int` }).from(schema.tokenMints),
  ]);
  return {
    events: Number(events[0]?.c ?? 0),
    scores: Number(scores[0]?.c ?? 0),
    relationships: Number(relationships[0]?.c ?? 0),
    tokens: Number(tokens[0]?.c ?? 0),
  };
}

async function runBootstrap(db: Database): Promise<BootstrapResult> {
  const startedAt = Date.now();
  const status = getDataSourceStatus();
  const epoch = await ensureSyntheticWorldConfigured(db);
  await seedFormulaAndProfiles(db);

  let seededSynthetic = false;
  let graphRebuilt = false;
  let walletsScored = 0;

  if (status.mode === "synthetic") {
    const version = await readMeta<number>(db, META_BOOTSTRAP_VERSION);
    const counts = await countRows(db);
    const fixtureIntact = counts.events > 0 && counts.scores > 0 && counts.relationships > 0 && counts.tokens > 0;
    if (version === BOOTSTRAP_VERSION && fixtureIntact) {
      // Fixture already present in the persisted database; nothing to recompute at boot.
      return {
        dataSource: status.mode,
        epoch,
        seededSynthetic: false,
        graphRebuilt: false,
        walletsScored: 0,
        events: counts.events,
        durationMs: Date.now() - startedAt,
      };
    }
    await seedSyntheticWorld(db);
    seededSynthetic = true;
    await rebuildGraphAndClusters(db);
    graphRebuilt = true;
    const analyses = await refreshAllWallets(db);
    walletsScored = analyses.length;
    const [{ refreshCalls }, { refreshTokenDiscovery }, { refreshNotifications }] = await Promise.all([
      import("./calls"),
      import("./tokens"),
      import("./notifications"),
    ]);
    await refreshCalls(db);
    await refreshTokenDiscovery(db);
    await refreshNotifications(db);
    await writeMeta(db, META_BOOTSTRAP_VERSION, BOOTSTRAP_VERSION);
  }

  const finalCounts = await countRows(db);
  return {
    dataSource: status.mode,
    epoch,
    seededSynthetic,
    graphRebuilt,
    walletsScored,
    events: finalCounts.events,
    durationMs: Date.now() - startedAt,
  };
}

const globalForBootstrap = globalThis as unknown as {
  __alphaHunterBootstrap?: Promise<BootstrapResult>;
  __alphaHunterBootstrapEpoch?: number | null;
};

/**
 * Ensure the database is seeded and configured. Cached in-process, keyed to the persisted
 * synthetic epoch so tests that reset the world re-run configuration.
 */
export async function ensureAppReady(): Promise<BootstrapResult> {
  const db = await getDb();
  if (globalForBootstrap.__alphaHunterBootstrap) {
    return globalForBootstrap.__alphaHunterBootstrap;
  }
  const promise = runBootstrap(db).catch((error) => {
    globalForBootstrap.__alphaHunterBootstrap = undefined;
    throw error;
  });
  globalForBootstrap.__alphaHunterBootstrap = promise;
  const result = await promise;
  globalForBootstrap.__alphaHunterBootstrapEpoch = result.epoch;
  return result;
}

/** Test helper: drop the cached bootstrap promise so the next call re-evaluates. */
export function resetBootstrapCache(): void {
  globalForBootstrap.__alphaHunterBootstrap = undefined;
  globalForBootstrap.__alphaHunterBootstrapEpoch = undefined;
}

export { META_SYNTHETIC_EPOCH, eq };
