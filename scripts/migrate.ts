import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";

/**
 * Apply migrations to the local PGlite database (or DATABASE_URL when set via src/lib/db).
 * Run with: npm run db:migrate
 */
async function main(): Promise<void> {
  const dataDir = path.resolve(process.cwd(), process.env.PGDATA_DIR?.trim() || ".pgdata");
  const client = new PGlite(dataDir);
  await client.waitReady;
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: path.join(process.cwd(), "drizzle") });
  console.log(`[db:migrate] migrations applied to ${dataDir}`);
  await client.close();
}

main().catch((error) => {
  console.error("[db:migrate] failed", error);
  process.exit(1);
});
