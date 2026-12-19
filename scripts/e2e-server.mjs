#!/usr/bin/env node
/**
 * Starts a disposable Next.js dev server for the Playwright end-to-end suite.
 *
 * - Recreates a dedicated PGlite directory (.pgdata-e2e by default) on every run so the
 *   deterministic synthetic fixture is seeded from scratch. The developer database
 *   (.pgdata) is never touched; only one process may hold a PGlite directory at a time.
 * - Forces DATA_SOURCE=synthetic and clears DATABASE_URL so e2e never talks to a real
 *   provider or a production Postgres even when those variables exist in the shell.
 * - Server-only env (RATE_LIMIT_*, CRON_SECRET) is inherited from the caller.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";

const root = process.cwd();
const port = process.env.E2E_PORT ?? "3210";
const dataDir = path.resolve(root, process.env.E2E_PGDATA_DIR ?? ".pgdata-e2e");

fs.rmSync(dataDir, { recursive: true, force: true });

const nextBin = path.join(root, "node_modules", "next", "dist", "bin", "next");
const child = spawn(process.execPath, [nextBin, "dev", "-p", port], {
  cwd: root,
  stdio: "inherit",
  env: {
    ...process.env,
    PGDATA_DIR: dataDir,
    DATABASE_URL: "",
    DATA_SOURCE: "synthetic",
    NEXT_TELEMETRY_DISABLED: "1",
  },
});

let stopping = false;
function stop(code) {
  if (stopping) return;
  stopping = true;
  try {
    child.kill();
  } catch {
    /* already gone */
  }
  process.exit(code);
}

process.on("SIGINT", () => stop(130));
process.on("SIGTERM", () => stop(143));
child.on("exit", (code) => {
  if (!stopping) {
    stopping = true;
    process.exit(code ?? 1);
  }
});
