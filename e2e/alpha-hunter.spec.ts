import { test, expect, type Page } from "@playwright/test";

/**
 * End-to-end coverage for PRD §17.3 against the deterministic synthetic fixture.
 * Every test starts with a fresh browser context, i.e. a brand-new anonymous identity.
 */
const ORION = "BrUsGAt6Txk2r5w8D2tUYCL5pEvnw9xJs5cU7eKMPUFM";
const ORION_LABEL = "Orion";

interface CallListItem {
  id: string;
  tokenSymbol: string;
  status: string;
  outcome: {
    finalStatus: string;
    simulatedPnlMicro: string;
    simulatedRoiPct: number | null;
    exitReason: string | null;
  } | null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Wait until the client bundle has downloaded and React has hydrated the page, so client
 * islands (scan form, track buttons, paper manager) have attached event handlers before
 * they are clicked. Next dev compiles/serves chunks lazily, so DOM visibility alone is not
 * enough. React marks hydrated host nodes with a __reactFiber$ property.
 */
async function waitForHydration(page: Page): Promise<void> {
  await page.waitForFunction(
    () => {
      const root = document.querySelector("main");
      return Boolean(root && Object.keys(root).some((key) => key.startsWith("__reactFiber$")));
    },
    undefined,
    { timeout: 60_000 },
  );
}

/**
 * The Next.js proxy mints the anonymous httpOnly device cookie on page requests. Visit "/"
 * first so identity-dependent pages (watchlist, paper books, custom profiles) see the cookie
 * on their first server render instead of showing the "identity is initialising" notice.
 */
async function openAsNewDevice(page: Page, path: string): Promise<void> {
  await page.goto("/");
  await page.goto(path);
  await waitForHydration(page);
}

test("scans a wallet, shows the overview, opens position history and bubble map, then tracks it into the watchlist", async ({ page }) => {
  await openAsNewDevice(page, "/wallets");
  await expect(page.getByRole("heading", { level: 1, name: /Scan and analyse any Solana wallet/ })).toBeVisible();

  // --- Scan wallet and see overview -------------------------------------------------
  await page.getByLabel("Solana wallet address").fill(ORION);
  await page.getByRole("button", { name: "Scan wallet" }).click();

  const openAnalysis = page.getByRole("link", { name: "Open wallet analysis" });
  await expect(openAnalysis).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Scan complete").first()).toBeVisible();
  await expect(page.getByText("Reused cached analytics").first()).toBeVisible();

  await openAnalysis.click();
  await expect(page).toHaveURL(new RegExp(`/wallets/${ORION}$`));
  await expect(page.getByRole("heading", { level: 1, name: new RegExp(ORION_LABEL) })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Explainable scores" })).toBeVisible();
  await expect(page.getByText("Copy Trading score", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Data quality & freshness" })).toBeVisible();
  await expect(page.getByText(/All metrics on this page are synthetic fixture results/)).toBeVisible();

  // --- Open position history --------------------------------------------------------
  await page.getByRole("link", { name: "Positions & Trades", exact: true }).click();
  await expect(page).toHaveURL(/tab=positions/);
  await expect(page.getByRole("heading", { name: /^Positions \(\d+ of \d+\)/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Closed trades \(\d+\)/ })).toBeVisible();
  await expect(page.getByText("Open positions", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Verified realized PnL", { exact: true }).first()).toBeVisible();

  // Filter the position table (server-rendered GET form).
  await page.getByLabel("Status").selectOption("closed");
  await page.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page).toHaveURL(/status=closed/);
  await expect(page.getByRole("heading", { name: /^Positions \(\d+ of \d+\)/ })).toBeVisible();

  // --- Explore bubble map -----------------------------------------------------------
  await page.getByRole("link", { name: "Bubble Map", exact: true }).click();
  await expect(page).toHaveURL(/tab=bubble/);
  const bubbleSvg = page.locator('svg[aria-label^="Relationship bubble map"]');
  await expect(bubbleSvg).toBeVisible();
  await expect(page.getByText(/\d+ nodes/).first()).toBeVisible();
  await expect(page.getByText("Focal wallet").first()).toBeVisible();
  await page.getByTitle("Zoom in").click();
  await page.getByTitle("Reset zoom / pan").click();
  await page.getByRole("link", { name: "2-hop", exact: true }).click();
  await expect(page).toHaveURL(/depth=2/);
  await expect(page.locator('svg[aria-label^="Relationship bubble map"]')).toBeVisible();

  // --- Track wallet from Wallet Explorer --------------------------------------------
  await page.locator("aside").getByRole("link", { name: "Wallet Explorer", exact: true }).click();
  await expect(page).toHaveURL(/\/wallets$/);
  const orionRow = page.locator("tbody tr").filter({ has: page.locator(`a[href="/wallets/${ORION}"]`) });
  await expect(orionRow).toHaveCount(1);
  await orionRow.locator('button[title^="Track on this device"]').click();
  await expect(orionRow.locator('button[title^="Tracked on this device"]')).toBeVisible();

  // The wallet page reflects the tracked state (forward-only "tracked since" banner).
  await orionRow.locator(`a[href="/wallets/${ORION}"]`).click();
  await expect(page).toHaveURL(new RegExp(`/wallets/${ORION}$`));
  await expect(page.getByText(/Tracked since /).first()).toBeVisible();

  // --- See wallet in watchlist ------------------------------------------------------
  await page.locator("aside").getByRole("link", { name: "Watchlist", exact: true }).click();
  await expect(page).toHaveURL(/\/watchlist$/);
  await expect(page.getByRole("heading", { name: "Tracked wallets (1)" })).toBeVisible();
  await expect(page.locator(`a[href="/wallets/${ORION}"]`).first()).toBeVisible();
});

test("tracks a wallet from the Best Traders leaderboard and shows it in the watchlist", async ({ page }) => {
  await openAsNewDevice(page, "/traders");
  await expect(page.getByRole("heading", { level: 1, name: "Best Traders" })).toBeVisible();

  const rows = page.locator("table tbody tr");
  await expect(rows.first()).toBeVisible();
  const rowCount = await rows.count();

  // Pick a trackable row for a wallet other than Orion so this journey is independent.
  let targetRow = rows.first();
  let targetLabel = "";
  for (let i = 0; i < rowCount; i += 1) {
    const row = rows.nth(i);
    if ((await row.locator('button[title^="Track on this device"]').count()) === 0) continue;
    const label = ((await row.locator("td").nth(1).locator("a").first().textContent()) ?? "").trim();
    if (label && label !== ORION_LABEL) {
      targetRow = row;
      targetLabel = label;
      break;
    }
  }
  expect(targetLabel, "expected a trackable leaderboard row for a wallet other than Orion").not.toBe("");

  await targetRow.locator('button[title^="Track on this device"]').click();
  await expect(targetRow.locator('button[title^="Tracked on this device"]')).toBeVisible();

  await page.locator("aside").getByRole("link", { name: "Watchlist", exact: true }).click();
  await expect(page).toHaveURL(/\/watchlist$/);
  await expect(page.getByRole("heading", { name: "Tracked wallets (1)" })).toBeVisible();
  await expect(page.getByRole("link", { name: targetLabel, exact: true }).first()).toBeVisible();
});

test("shows Insider Coins and Top Coins with raw-wallet and independent-cluster counts", async ({ page }) => {
  await openAsNewDevice(page, "/insider-coins");
  await expect(page.getByRole("heading", { level: 1, name: "Insider Coins", exact: true })).toBeVisible();
  await expect(page.getByText("Raw candidate wallets", { exact: true })).toBeVisible();
  await expect(page.getByText("Independent clusters", { exact: true })).toBeVisible();
  await expect(page.getByText("Same-cluster-only tokens", { exact: true })).toBeVisible();
  const insiderTokenLinks = page.locator('a[href^="/tokens/"]');
  await expect(insiderTokenLinks.first()).toBeVisible();
  expect(await insiderTokenLinks.count()).toBeGreaterThan(0);

  await page.locator("aside").getByRole("link", { name: "Top Coins", exact: true }).click();
  await expect(page).toHaveURL(/\/top-coins$/);
  await expect(page.getByRole("heading", { level: 1, name: "Top Coins", exact: true })).toBeVisible();
  await expect(page.getByText("Raw candidate wallets", { exact: true })).toBeVisible();
  await expect(page.getByText("Independent clusters", { exact: true })).toBeVisible();
  await expect(page.getByText("Same-cluster-only tokens", { exact: true })).toBeVisible();
  const topTokenLinks = page.locator('a[href^="/tokens/"]');
  await expect(topTokenLinks.first()).toBeVisible();
  expect(await topTokenLinks.count()).toBeGreaterThan(0);
});

test("creates a custom paper profile and runs a wallet copy simulation", async ({ page }) => {
  await openAsNewDevice(page, "/paper");
  await expect(page.getByRole("heading", { level: 1, name: "Paper Trading", exact: true })).toBeVisible();

  const profileName = `E2E Slow Follower ${Date.now()}`;

  // --- Create paper profile ---------------------------------------------------------
  await page.getByRole("link", { name: /Execution profiles/ }).click();
  await expect(page.getByRole("heading", { name: "Create a custom execution profile" })).toBeVisible();
  const profileForm = page.locator("form").filter({ has: page.getByPlaceholder("e.g. Slow $250 follower") });
  await profileForm.getByPlaceholder("e.g. Slow $250 follower").fill(profileName);
  await profileForm.locator("select").first().selectOption("conservative");
  await profileForm.getByRole("button", { name: "Save custom profile" }).click();

  const createdLine = page.getByText(new RegExp(`Custom profile "${escapeRegExp(profileName)}" created \\(`));
  await expect(createdLine).toBeVisible({ timeout: 30_000 });
  const noticeText = (await createdLine.textContent()) ?? "";
  const idMatch = noticeText.match(/created \(([^)]+)\)/);
  if (!idMatch || !idMatch[1]) throw new Error(`Could not read the new profile id from notice: ${noticeText}`);
  const profileId = idMatch[1];

  // --- Run paper simulation ---------------------------------------------------------
  await page.getByRole("link", { name: /Wallet copy simulation/ }).click();
  await expect(page.getByRole("heading", { name: "Run a copy-trading simulation for any wallet" })).toBeVisible();
  const simForm = page.locator("form").filter({ has: page.getByPlaceholder("Solana wallet address") });
  await simForm.getByPlaceholder("Solana wallet address").fill(ORION);
  await simForm.locator("select").selectOption(profileId);
  await simForm.getByRole("button", { name: "Run simulation" }).click();

  await expect(page.getByText(`profile ${profileId}`, { exact: false }).first()).toBeVisible({ timeout: 45_000 });
  await expect(page.getByText("Simulator copy-sim@1.0.0").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: /Simulation result/ })).toBeVisible();
  await expect(page.getByText("Open positions at snapshot", { exact: true })).toBeVisible();
  await expect(page.getByText("Net ROI", { exact: true }).first()).toBeVisible();

  const runsCard = page.locator("section").filter({ has: page.getByRole("heading", { name: "Recent stored simulation runs" }) });
  await expect(runsCard.locator("tbody tr").first()).toBeVisible();
  await expect(runsCard.locator("tbody tr").first()).toContainText(profileName);
});

test("call history opens a losing call and keeps it visible with its negative outcome", async ({ page }) => {
  await openAsNewDevice(page, "/calls");
  await expect(page.getByRole("heading", { level: 1, name: "Call History", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /^Calls \(\d+ shown of \d+\)/ })).toBeVisible();

  // Use the same query the page uses so the chosen call is on the first page of results.
  const apiRes = await page.request.get("/api/calls?statuses=closed&limit=25");
  expect(apiRes.ok()).toBeTruthy();
  const body = (await apiRes.json()) as { ok: boolean; data: { items: CallListItem[] } };
  expect(body.ok).toBe(true);
  const losing = body.data.items.find(
    (c) => c.outcome !== null && BigInt(c.outcome.simulatedPnlMicro) < 0n && (c.outcome.simulatedRoiPct ?? 0) < 0,
  );
  if (!losing) throw new Error("Expected at least one closed losing call among the newest 25 closed calls in the synthetic fixture.");

  await page.goto("/calls?statuses=closed");
  const row = page.locator("tbody tr").filter({ has: page.locator(`a[href="/calls/${losing.id}"]`) });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("$" + losing.tokenSymbol);
  await expect(row.locator(".text-negative").first()).toBeVisible();

  // --- View call in Call History ----------------------------------------------------
  await page.locator(`a[href="/calls/${losing.id}"]`).last().click();
  await expect(page).toHaveURL(new RegExp(`/calls/${escapeRegExp(losing.id)}$`));
  await expect(page.getByText("Immutable call record")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Evaluated outcome (paper simulation)" })).toBeVisible();
  await expect(page.locator("h1")).toContainText("$" + losing.tokenSymbol);
  await expect(page.getByText("Simulated PnL", { exact: true }).first()).toBeVisible();
  await expect(page.locator(".text-negative").first()).toBeVisible();

  // --- Verify the losing call remains visible in Call History -----------------------
  await page.goto("/calls?statuses=closed");
  const rowAgain = page.locator("tbody tr").filter({ has: page.locator(`a[href="/calls/${losing.id}"]`) });
  await expect(rowAgain).toHaveCount(1);
  await expect(rowAgain.locator(".text-negative").first()).toBeVisible();
});

test("keeps watchlists, paper portfolios and custom profiles private between anonymous identities", async ({ browser }) => {
  const suffix = Date.now();
  const profileName = `Private profile ${suffix}`;
  const portfolioName = `Private book ${suffix}`;

  // --- Identity A creates personal data ---------------------------------------------
  const contextA = await browser.newContext();
  const pageA = await contextA.newPage();
  await pageA.goto("/");

  const watchRes = await pageA.request.post("/api/watchlist/wallets", {
    data: { wallet: ORION, walletLabel: ORION_LABEL, source: "e2e_privacy" },
  });
  expect(watchRes.ok(), await watchRes.text()).toBeTruthy();

  const profileRes = await pageA.request.post("/api/simulations/profiles", {
    data: { name: profileName, description: "Private e2e profile", params: { detectionDelaySec: 12 } },
  });
  expect(profileRes.ok(), await profileRes.text()).toBeTruthy();
  const profile = ((await profileRes.json()) as { data: { id: string } }).data;
  expect(profile.id).toBeTruthy();

  const portfolioRes = await pageA.request.post("/api/paper-portfolios", {
    data: { name: portfolioName, profileId: profile.id, startingBalanceUsd: 5000, backfillHistory: true },
  });
  expect(portfolioRes.ok(), await portfolioRes.text()).toBeTruthy();
  const portfolio = ((await portfolioRes.json()) as { data: { portfolio: { id: string; trackingMode: string } } }).data.portfolio;
  expect(portfolio.id).toBeTruthy();
  expect(portfolio.trackingMode).toBe("hindsight_replay");

  const perfA = await pageA.request.get(`/api/paper-portfolios/${portfolio.id}/performance`);
  expect(perfA.ok(), await perfA.text()).toBeTruthy();

  // --- Identity B is a separate browser context with its own anonymous device cookie --
  const contextB = await browser.newContext();
  const pageB = await contextB.newPage();
  await pageB.goto("/");

  const meB = (await (await pageB.request.get("/api/me")).json()) as { data: { counts: Record<string, number> } };
  expect(meB.data.counts).toEqual({ walletWatch: 0, clusterWatch: 0, tokenWatch: 0, paperPortfolios: 0, customProfiles: 0, alertRules: 0 });

  const profilesB = (await (await pageB.request.get("/api/simulations/profiles")).json()) as {
    data: { items: Array<{ id: string; kind: string }> };
  };
  expect(profilesB.data.items.some((p) => p.id === profile.id)).toBe(false);
  expect(profilesB.data.items.filter((p) => p.kind === "custom")).toHaveLength(0);

  const booksB = (await (await pageB.request.get("/api/paper-portfolios")).json()) as {
    data: { items: Array<{ portfolio: { id: string } }> };
  };
  expect(booksB.data.items).toHaveLength(0);

  // Cross-identity reads and writes must not touch A's records.
  const crossPerf = await pageB.request.get(`/api/paper-portfolios/${portfolio.id}/performance`);
  expect(crossPerf.status()).toBe(404);

  const crossDeleteBook = await pageB.request.delete(`/api/paper-portfolios/${portfolio.id}`);
  const crossDeleteBookBody = (await crossDeleteBook.json()) as { ok: boolean; data?: { deleted: boolean } };
  expect(crossDeleteBookBody.ok).toBe(true);
  expect(crossDeleteBookBody.data?.deleted).toBe(false);

  const crossDeleteProfile = await pageB.request.delete(`/api/simulations/profiles/${profile.id}`);
  expect([403, 404]).toContain(crossDeleteProfile.status());

  // B's UI renders none of A's private data.
  await pageB.goto("/watchlist");
  await expect(pageB.getByText("Nothing tracked yet")).toBeVisible();
  await pageB.goto("/paper");
  await expect(pageB.getByText(portfolioName)).toHaveCount(0);
  await expect(pageB.getByText(profileName)).toHaveCount(0);

  // --- A's data is still intact and visible to A ------------------------------------
  await pageA.goto("/watchlist");
  await expect(pageA.getByRole("heading", { name: "Tracked wallets (1)" })).toBeVisible();
  await pageA.goto("/paper");
  await expect(pageA.getByText(portfolioName).first()).toBeVisible();

  const profilesA = (await (await pageA.request.get("/api/simulations/profiles")).json()) as {
    data: { items: Array<{ id: string }> };
  };
  expect(profilesA.data.items.some((p) => p.id === profile.id)).toBe(true);
  const booksA = (await (await pageA.request.get("/api/paper-portfolios")).json()) as {
    data: { items: Array<{ portfolio: { id: string } }> };
  };
  expect(booksA.data.items.some((b) => b.portfolio.id === portfolio.id)).toBe(true);

  await contextA.close();
  await contextB.close();
});
