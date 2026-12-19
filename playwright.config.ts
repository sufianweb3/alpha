import { defineConfig, devices } from "@playwright/test";

/**
 * Playwright config for the PRD §17.3 end-to-end checks.
 *
 * `test:e2e` boots a disposable dev server (scripts/e2e-server.mjs) on port 3210 with its
 * own PGlite directory (.pgdata-e2e) and the synthetic fixture data source, so it can run
 * alongside a developer server that holds .pgdata. The suite is serial (1 worker) because
 * scans, telemetry and the shared fixture DB are process-wide state.
 */
const PORT = Number(process.env.E2E_PORT ?? 3210);
/**
 * Use localhost (not 127.0.0.1) so the browser origin matches what `next dev` allows for
 * its HMR/dev resources; otherwise Next blocks the dev websocket as cross-origin.
 */
const baseURL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "node scripts/e2e-server.mjs",
    url: baseURL,
    reuseExistingServer: false,
    timeout: 180_000,
    env: {
      E2E_PORT: String(PORT),
      E2E_PGDATA_DIR: ".pgdata-e2e",
      DATA_SOURCE: "synthetic",
      DATABASE_URL: "",
      RATE_LIMIT_API_PER_MIN: "10000",
      RATE_LIMIT_SCAN_PER_MIN: "1000",
    },
  },
});
