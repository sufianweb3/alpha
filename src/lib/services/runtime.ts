import { and, asc, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { getDb, schema } from "@/lib/db";
import type { Database } from "@/lib/db";
import type {
  EventType,
  NormalizedEvent,
  TokenInfo,
} from "@/lib/domain/types";
import { configureSyntheticWorld, getSyntheticWorld } from "@/lib/providers/synthetic/world";
import { getDataSourceStatus } from "@/lib/providers/registry";

export const META_SYNTHETIC_EPOCH = "synthetic_world_epoch";
export const META_BOOTSTRAP_VERSION = "bootstrap_version";
export const BOOTSTRAP_VERSION = 3;

export type Db = Database;

export async function readMeta<T>(db: Db, key: string): Promise<T | null> {
  const rows = await db.select().from(schema.appMeta).where(eq(schema.appMeta.key, key)).limit(1);
  if (rows.length === 0) return null;
  return rows[0]!.value as T;
}

export async function writeMeta(db: Db, key: string, value: unknown): Promise<void> {
  await db
    .insert(schema.appMeta)
    .values({ key, value: value as never, updatedAt: new Date() })
    .onConflictDoUpdate({ target: schema.appMeta.key, set: { value: value as never, updatedAt: new Date() } });
}

/**
 * In synthetic mode every calculation uses the persisted world anchor as "now" so that
 * results are deterministic across cold starts. In live mode "now" is the wall clock.
 */
export function nowTs(): number {
  const status = getDataSourceStatus();
  if (status.mode === "synthetic") return getSyntheticWorld().anchor;
  return Math.floor(Date.now() / 1000);
}

/**
 * Make sure the synthetic world cache matches the epoch persisted in app_meta. Creates the
 * epoch on first boot. Must be awaited before any synthetic provider call.
 */
export async function ensureSyntheticWorldConfigured(db: Db): Promise<number> {
  let epoch = await readMeta<number>(db, META_SYNTHETIC_EPOCH);
  if (typeof epoch !== "number" || !Number.isFinite(epoch)) {
    const candidate = Math.floor(Date.now() / 1000);
    await db
      .insert(schema.appMeta)
      .values({ key: META_SYNTHETIC_EPOCH, value: candidate, updatedAt: new Date() })
      .onConflictDoNothing({ target: schema.appMeta.key });
    epoch = (await readMeta<number>(db, META_SYNTHETIC_EPOCH)) ?? candidate;
  }
  configureSyntheticWorld(Number(epoch));
  return Number(epoch);
}

export function toNormalizedEvent(row: typeof schema.transactionEvents.$inferSelect): NormalizedEvent {
  return {
    chain: "solana",
    signature: row.signature,
    eventIndex: row.eventIndex,
    slot: Number(row.slot),
    blockTime: Number(row.blockTime),
    wallet: row.wallet,
    type: row.type as EventType,
    mint: row.mint,
    tokenAmountRaw: row.tokenAmountRaw === null ? null : String(row.tokenAmountRaw),
    tokenDecimals: row.tokenDecimals,
    solLamports: row.solLamports === null ? null : String(row.solLamports),
    feeLamports: row.feeLamports === null ? null : String(row.feeLamports),
    priorityFeeLamports: row.priorityFeeLamports === null ? null : String(row.priorityFeeLamports),
    solPriceUsd: row.solPriceUsd === null ? null : String(row.solPriceUsd),
    priceUsd: row.priceUsd === null ? null : String(row.priceUsd),
    dex: row.dex,
    pool: row.pool,
    counterparty: row.counterparty,
    source: row.source,
    confidence: row.confidence,
  };
}

export async function loadWalletEvents(db: Db, wallet: string): Promise<NormalizedEvent[]> {
  const rows = await db
    .select()
    .from(schema.transactionEvents)
    .where(eq(schema.transactionEvents.wallet, wallet))
    .orderBy(
      asc(schema.transactionEvents.blockTime),
      asc(schema.transactionEvents.slot),
      asc(schema.transactionEvents.signature),
      asc(schema.transactionEvents.eventIndex),
    );
  return rows.map(toNormalizedEvent);
}

export async function loadEventsForWallets(db: Db, wallets: string[]): Promise<Map<string, NormalizedEvent[]>> {
  const map = new Map<string, NormalizedEvent[]>();
  for (const w of wallets) map.set(w, []);
  const chunkSize = 200;
  for (let i = 0; i < wallets.length; i += chunkSize) {
    const chunk = wallets.slice(i, i + chunkSize);
    const rows = await db
      .select()
      .from(schema.transactionEvents)
      .where(inArray(schema.transactionEvents.wallet, chunk))
      .orderBy(
        asc(schema.transactionEvents.blockTime),
        asc(schema.transactionEvents.slot),
        asc(schema.transactionEvents.signature),
        asc(schema.transactionEvents.eventIndex),
      );
    for (const row of rows) {
      const list = map.get(row.wallet);
      if (list) list.push(toNormalizedEvent(row));
    }
  }
  return map;
}

export async function loadEventsInRange(
  db: Db,
  options: { fromTs?: number; toTs?: number; limit?: number; types?: EventType[] } = {},
): Promise<NormalizedEvent[]> {
  const conds = [];
  if (options.fromTs !== undefined) conds.push(gte(schema.transactionEvents.blockTime, options.fromTs));
  if (options.toTs !== undefined) conds.push(lte(schema.transactionEvents.blockTime, options.toTs));
  if (options.types && options.types.length > 0) conds.push(inArray(schema.transactionEvents.type, options.types));
  const rows = await db
    .select()
    .from(schema.transactionEvents)
    .where(conds.length > 0 ? and(...conds) : undefined)
    .orderBy(desc(schema.transactionEvents.blockTime), asc(schema.transactionEvents.eventIndex))
    .limit(Math.min(options.limit ?? 500, 2000));
  return rows.map(toNormalizedEvent);
}

export async function countEvents(db: Db): Promise<number> {
  const rows = await db.select({ count: sql<number>`count(*)::int` }).from(schema.transactionEvents);
  return Number(rows[0]?.count ?? 0);
}

export async function loadTokens(db: Db, mints?: string[]): Promise<Map<string, TokenInfo>> {
  const rows =
    mints && mints.length > 0
      ? await db.select().from(schema.tokenMints).where(inArray(schema.tokenMints.mint, mints))
      : await db.select().from(schema.tokenMints);
  const map = new Map<string, TokenInfo>();
  for (const row of rows) {
    map.set(row.mint, {
      mint: row.mint,
      symbol: row.symbol,
      name: row.name,
      decimals: row.decimals,
      launchTime: row.launchTime === null ? null : Number(row.launchTime),
      poolReadyTime: row.poolReadyTime === null ? null : Number(row.poolReadyTime),
      rugTime: row.rugTime === null ? null : Number(row.rugTime),
      dex: row.dex,
      deployer: row.deployer,
    });
  }
  return map;
}

export async function loadCoverageBase(db: Db, wallet: string) {
  const rows = await db.select().from(schema.dataCoverage).where(eq(schema.dataCoverage.wallet, wallet)).limit(1);
  return (rows[0]?.coverage as unknown as import("@/lib/domain/types").CoverageBase | undefined) ?? null;
}

export async function getDbInstance(): Promise<Db> {
  return getDb();
}
