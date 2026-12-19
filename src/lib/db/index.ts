import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { migrate as migratePg } from "drizzle-orm/node-postgres/migrator";
import { Pool, type Pool as PgPool } from "pg";
import * as schema from "./schema";

export type Database = NodePgDatabase<typeof schema>;

interface DbHolder {
  promise?: Promise<Database>;
  pool?: PgPool;
  pglite?: PGlite;
  driver?: "pglite" | "pg";
}

const globalForDb = globalThis as unknown as { __alphaHunterDb?: DbHolder };
const holder: DbHolder = (globalForDb.__alphaHunterDb ??= {});

const migrationsFolder = () => path.join(process.cwd(), "drizzle");

async function initDb(): Promise<Database> {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (databaseUrl) {
    const pool = new Pool({
      connectionString: databaseUrl,
      max: Number(process.env.PG_POOL_MAX ?? 5),
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
    });
    const db = drizzlePg(pool, { schema });
    await migratePg(db, { migrationsFolder: migrationsFolder() });
    holder.pool = pool;
    holder.driver = "pg";
    return db;
  }

  const dataDir = path.resolve(process.cwd(), process.env.PGDATA_DIR?.trim() || ".pgdata");
  const client = new PGlite(dataDir);
  await client.waitReady;
  const db = drizzlePglite(client, { schema });
  await migratePglite(db, { migrationsFolder: migrationsFolder() });
  // Cast: both drivers expose the same query builder surface used by the app.
  const typed = db as unknown as Database;
  holder.pglite = client;
  holder.driver = "pglite";
  return typed;
}

export function getDb(): Promise<Database> {
  if (!holder.promise) {
    holder.promise = initDb().catch((error) => {
      holder.promise = undefined;
      throw error;
    });
  }
  return holder.promise;
}

export function getDbDriver(): "pglite" | "pg" | undefined {
  return holder.driver;
}

export async function closeDb(): Promise<void> {
  if (holder.pglite) {
    await holder.pglite.close();
  }
  if (holder.pool) {
    await holder.pool.end();
  }
  holder.promise = undefined;
  holder.pglite = undefined;
  holder.pool = undefined;
  holder.driver = undefined;
}

export { schema };
