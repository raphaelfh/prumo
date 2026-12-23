/**
 * "Connect my Claude" in a real browser: allowing on the real consent page, the dialog by keyboard,
 * the top bar at each width, a phone, axe in both themes, and the sentence Methods prints. Only the
 * first test makes a real connection; the others answer the connections read themselves. No test
 * reaches claude.ai: the redirect back to it is answered here. Every test makes its own project
 * through "New Project" and deletes it after.
 *
 * The first test needs OAuth on: PUBLIC_API_URL (this API) and PUBLIC_APP_URL (this web app) on
 * the backend. Runs in `local-ui`.
 */
import { createHash, randomBytes } from "node:crypto";

import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type BrowserContext, type Locator, type Page } from "@playwright/test";

import { loginViaUi, loginViaUiAs } from "../_fixtures/auth";
import { loadE2EEnv } from "../_fixtures/env";
import { FIXTURE_PASSWORD, REVIEWER_B_EMAIL } from "../_fixtures/fixture-ids";
import { adminDelete, adminInsert } from "../_fixtures/supabase-admin";

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const CONNECTIONS = "**/api/v1/me/oauth-connections";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const CLIENT_NAME = "Claude e2e";
const CONNECT = "Connect my Claude";

test.describe.configure({ mode: "serial" });

/** What this test made, removed after it whatever way it ended. */
const made = { names: new Set<string>(), ids: new Set<string>(), windows: new Set<BrowserContext>() };

test.afterEach(async () => {
  for (const context of made.windows) await context.close().catch(() => undefined);
  for (const id of made.ids) await adminDelete("projects", `id=eq.${id}`).catch(() => undefined);
  for (const name of made.names) await adminDelete("projects", `name=eq.${encodeURIComponent(name)}`).catch(() => undefined);
  made.windows.clear();
  made.ids.clear();
  made.names.clear();
});

/** The dialog's connection line; a copy button has a status of its own, for screen readers. */
const connectionLine = (dialog: Locator) => dialog.locator('p[role="status"]');

const suffix = () => `${Date.now()}-${randomBytes(3).toString("hex")}`;

async function createProject(page: Page, name: string): Promise<string> {
  made.names.add(name);
  await page.getByRole("button", { name: "New Project" }).first().click();
  await page.getByPlaceholder(/Systematic Review on Type 2 Diabetes/).fill(name);
  await page.getByRole("button", { name: "Create Project" }).click();
  await expect(page).toHaveURL(/\/projects\/[0-9a-f-]{36}$/);
  const projectId = /\/projects\/([0-9a-f-]{36})$/.exec(page.url())![1];
  made.ids.add(projectId);
  return projectId;
}

const protocolUrl = (projectId: string) => `/projects/${projectId}?tab=protocol`;

async function openProtocol(page: Page, projectId: string): Promise<void> {
  await page.goto(protocolUrl(projectId));
  // A cold dev server compiles the project route on its first visit.
  await expect(page.getByLabel(/^(Title|Your question or idea)$/)).toBeVisible({ timeout: 30_000 });
}

async function startDocument(page: Page): Promise<void> {
  await page.getByLabel("Your question or idea").fill("Do statins help?");
  await page.getByRole("button", { name: "Fill it in myself" }).click();
  await expect(page.getByLabel("Title", { exact: true })).toBeVisible();
}

interface Row {
  id: string;
  client_name: string;
  scope: "read" | "read_write";
  ai_run: boolean;
  status: "active";
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
}

const row = (scope: Row["scope"]): Row => ({
  id: "0f6b2f0e-6a0e-4b57-9a55-1b1b9d6a3c11",
  client_name: "Claude",
  scope,
  ai_run: false,
  status: "active",
  created_at: "2026-12-01T10:00:00Z",
  last_used_at: null,
  expires_at: "2027-03-01T10:00:00Z",
});

/** The connections read answers what `state.rows` holds now; the real answer keeps its CORS headers. */
async function stubConnections(page: Page, state: { rows: Row[] }): Promise<void> {
  await page.route(CONNECTIONS, async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ok: true, data: state.rows } });
  });
}

/** Press Tab until the target has focus: the way a keyboard user gets there. */
async function tabTo(page: Page, target: Locator, key: "Tab" | "Shift+Tab" = "Tab"): Promise<void> {
  await expect(target).toBeVisible();
  for (let presses = 0; presses < 80; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target, `${key} never reached it`).toBeFocused();
}

async function settled(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().every((animation) => animation.playState !== "running"));
}

async function setTheme(page: Page, scheme: "light" | "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  if (scheme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await settled(page);
}

async function violations(page: Page, roots: string[]): Promise<string[]> {
  let builder = new AxeBuilder({ page });
  for (const root of roots) builder = builder.include(root);
  const result = await builder.withTags(AXE_TAGS).analyze();
  return result.violations.map(
    (violation) => `${violation.id}: ${violation.nodes.map((node) => `${node.target.join(" ")} ${node.failureSummary ?? ""}`).join(" | ")}`,
  );
}

async function scanBoth(page: Page, state: string, roots: string[]): Promise<void> {
  await settled(page);
  expect(await violations(page, roots), `${state}, light`).toEqual([]);
  await setTheme(page, "dark");
  expect(await violations(page, roots), `${state}, dark`).toEqual([]);
  await setTheme(page, "light");
}

async function expectNoSidewaysScroll(page: Page, where: string): Promise<void> {
  const widths = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(widths.scroll, `${where}: the page is wider than the screen`).toBeLessThanOrEqual(widths.inner);
}

/**
 * Buttons, link-buttons and menu items under these roots whose hit box (the `::after` of
 * ui/touch.ts included) is under 44px. A link inside a sentence is not one of them.
 */
async function smallTargets(page: Page, roots: string[]): Promise<string[]> {
  return page.evaluate((scopes) => {
    const small: string[] = [];
    const selector = scopes
      .flatMap((root) => [`${root} button`, `${root} a.inline-flex`, `${root} [role="button"]`, `${root} [role="menuitem"]`])
      .join(",");
    for (const element of document.querySelectorAll(selector)) {
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0 || getComputedStyle(element).visibility === "hidden") continue;
      const after = getComputedStyle(element, "::after");
      const grown = after.position === "absolute";
      const width = Math.max(box.width, grown ? parseFloat(after.width) || 0 : 0);
      const height = Math.max(box.height, grown ? parseFloat(after.height) || 0 : 0);
      if (width < 43.5 || height < 43.5) {
        const name = element.getAttribute("aria-label") ?? (element.textContent ?? "").trim().slice(0, 40);
        small.push(`${name || element.tagName} ${Math.round(width)}x${Math.round(height)}`);
      }
    }
    return small;
  }, roots);
}

/** Sends the browser to the consent page of a fresh request, after checking where it would go. */
async function consentUrl(request: APIRequestContext): Promise<string> {
  const env = loadE2EEnv();
  // Nothing is posted to a host that is not this machine.
  for (const url of [env.apiUrl, env.frontendUrl]) expect(["127.0.0.1", "localhost"], url).toContain(new URL(url).hostname);
  const discovery = await request.get(`${env.apiUrl}/.well-known/oauth-authorization-server`);
  test.skip(!discovery.ok() && !process.env.CI, "OAuth is off: set PUBLIC_API_URL and PUBLIC_APP_URL on the backend");
  expect(discovery.ok(), "OAuth must be on in CI").toBeTruthy();
  const { issuer } = (await discovery.json()) as { issuer: string };
  expect(new URL(issuer).origin).toBe(new URL(env.apiUrl).origin);

  const registered = await request.post(`${env.apiUrl}/register`, {
    data: { redirect_uris: [CALLBACK], client_name: CLIENT_NAME, token_endpoint_auth_method: "none" },
  });
  expect(registered.ok(), `register: ${registered.status()}`).toBeTruthy();
  const { client_id: clientId } = (await registered.json()) as { client_id: string };
  const authorize = new URL(`${env.apiUrl}/authorize`);
  authorize.search = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_challenge: createHash("sha256").update(randomBytes(32).toString("base64url")).digest("base64url"),
    code_challenge_method: "S256",
    scope: "read write",
    resource: `${new URL(issuer).origin}/mcp`,
    state: suffix(),
  }).toString();
  // Not followed: `page.route` sees no redirect hop, so where it goes is read before a browser goes there.
  const answer = await request.get(authorize.toString(), { maxRedirects: 0 });
  const consent = new URL(answer.headers()["location"]);
  expect(consent.origin, "consent must open on the frontend under test: check PUBLIC_APP_URL").toBe(new URL(env.frontendUrl).origin);
  return consent.href;
}

/** Only this web app, its API and Supabase are reached; claude.ai answers an empty page from here. */
async function onlyLocal(context: BrowserContext): Promise<void> {
  const env = loadE2EEnv();
  const local = [env.frontendUrl, env.apiUrl, env.supabaseUrl!].map((url) => new URL(url).origin);
  await context.route("**/*", (route) => {
    const { origin } = new URL(route.request().url());
    if (local.includes(origin)) return route.continue();
    if (origin === "https://claude.ai") return route.fulfill({ contentType: "text/html", body: "<title>claude</title>" });
    return route.abort();
  });
}

/** Text of a 62-character project name. */
function longName(): string {
  return `E2E connect ${suffix()} multicentre cohort of heart failure readmission`.slice(0, 62).padEnd(62, "x");
}

/** The window set so that the top bar is `target` px wide. */
async function setBarWidth(page: Page, target: number): Promise<void> {
  const header = page.locator("header");
  const measure = () => header.evaluate((element) => ({ bar: element.getBoundingClientRect().width, inner: window.innerWidth }));
  for (let attempt = 0; attempt < 2; attempt++) {
    const { bar, inner } = await measure();
    await page.setViewportSize({ width: Math.round(target + inner - bar), height: 800 });
  }
  await expect.poll(async () => (await measure()).bar, { message: `bar of ${target}px` }).toBe(target);
  await settled(page);
}

/**
 * What is wrong with the bar as painted: it scrolls, a control leaves it, two controls cover each
 * other, or a control's text is cut. The breadcrumb may truncate a long project name.
 */
async function barFaults(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const header = document.querySelector("header")!;
    const bar = header.getBoundingClientRect();
    const painted = (element: Element) => {
      const box = element.getBoundingClientRect();
      return box.width > 1 && box.height > 1 && getComputedStyle(element).visibility !== "hidden";
    };
    const nameOf = (element: Element) => element.getAttribute("aria-label") || (element.textContent ?? "").trim() || element.tagName;
    const controls = [...header.querySelectorAll("button, a, [role=tab]")].filter(painted);
    const faults: string[] = [];
    if (header.scrollWidth > header.clientWidth) faults.push(`the bar scrolls: ${header.scrollWidth} > ${header.clientWidth}`);
    controls.forEach((control, at) => {
      const a = control.getBoundingClientRect();
      if (a.left < bar.left - 0.5 || a.right > bar.right + 0.5) faults.push(`${nameOf(control)} leaves the bar`);
      // A button's transparent hit box widens its scroll size: only what clips can cut a name.
      for (const part of control.closest("nav") ? [] : [control, ...control.querySelectorAll("*")]) {
        if (getComputedStyle(part).overflowX !== "visible" && painted(part) && part.scrollWidth > part.clientWidth + 1) {
          faults.push(`${nameOf(control)} is cut`);
        }
      }
      for (const other of controls.slice(at + 1)) {
        if (control.contains(other) || other.contains(control)) continue;
        const b = other.getBoundingClientRect();
        if (a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5) {
          faults.push(`${nameOf(control)} over ${nameOf(other)}`);
        }
      }
    });
    return faults;
  });
}

/** Which of the foldable controls the bar must draw, by the table of the plan. */
function drawn(width: number, { manager, total }: { manager: boolean; total: boolean }) {
  return {
    total: total && width >= 400,
    connect: manager && width >= 1120,
    versions: width >= (manager ? 1440 : 1088),
  };
}

/** The bar at this width: what the table says is drawn, nothing wrong, and the menu offers the rest. */
async function checkBar(
  page: Page,
  width: number,
  state: { name: string; manager: boolean; total: boolean; versions: boolean; documentItems: boolean; connectLabel?: string },
): Promise<void> {
  const where = `${state.name} at ${width}px`;
  await setBarWidth(page, width);
  const header = page.locator("header");
  // The two views of the protocol: pills, or their menu on a small bar. The bar is never measured without them.
  await expect(header.getByRole("tab", { name: "Board" }).or(header.getByRole("button", { name: "Document", exact: true })), where).toBeVisible();
  const want = drawn(width, state);
  const connect = state.connectLabel ?? CONNECT;
  const controls: [shown: boolean, offered: boolean, button: Locator, item: RegExp][] = [
    [want.total, state.total, header.locator("#protocol-missing-total"), /^\d+ left$/],
    [want.connect, state.manager, header.getByRole("button", { name: connect, exact: true }), new RegExp(`^${connect}$`)],
    [want.versions, state.versions, header.getByRole("button", { name: /^Versions/ }), /^Versions/],
  ];
  // By visibility: a folded button stays in the page, and a reader's total is text, not a button.
  for (const [shown, offered, control] of controls) await expect(control, where).toBeVisible({ visible: shown && offered });
  expect(await barFaults(page), where).toEqual([]);
  await expectNoSidewaysScroll(page, where);

  const expected = controls.filter(([shown, offered]) => offered && !shown).map(([, , , item]) => item);
  if (state.documentItems) expected.push(/^Copy for PROSPERO$/, /^Export \.md$/);
  const more = header.getByRole("button", { name: "More actions" });
  if (expected.length === 0) {
    await expect(more, `${where}: an empty menu`).toHaveCount(0);
    return;
  }
  await more.click();
  await expect(page.getByRole("menuitem"), where).toHaveText(expected);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem")).toHaveCount(0);
}

test.describe("Connect my Claude", () => {
  test.use({ actionTimeout: 10_000 });

  test("allow with the box ticked on the real consent page, and the protocol page says Connected", async ({ page, context, request }) => {
    test.slow();
    const env = loadE2EEnv();
    const consent = await consentUrl(request);
    await onlyLocal(context);
    const token = await loginViaUi(page);
    const headers = { Authorization: `Bearer ${token}` };
    try {
      const projectId = await createProject(page, `E2E connect allow ${suffix()}`);
      await openProtocol(page, projectId);
      await page.locator("#protocol-connect-button").click();
      const dialog = page.getByRole("dialog", { name: CONNECT });
      await expect(dialog.getByRole("button", { name: "Check the connection" })).toBeVisible();

      const consentPage = await context.newPage();
      await consentPage.goto(consent);
      const box = consentPage.getByRole("checkbox", { name: "Edit project setup" });
      await expect(box).not.toBeChecked();
      await box.check();
      await consentPage.getByRole("button", { name: "Allow" }).click();
      await expect(consentPage).toHaveURL(new RegExp(`^${CALLBACK}\\?code=`));
      await consentPage.close();

      await dialog.getByRole("button", { name: "Check the connection" }).click();
      await expect(connectionLine(dialog)).toContainText(`${CLIENT_NAME} can read and edit.`);
      // The bar is behind the modal dialog, so it is read by id.
      await expect(page.locator("#protocol-connect-button")).toHaveText("Connected");
      // Its name is read once the dialog is gone: behind it the bar is hidden from screen readers.
      await page.keyboard.press("Escape");
      await expect(page.locator("#protocol-connect-button")).toHaveAccessibleName("Claude connected");
    } finally {
      const list = await request.get(`${env.apiUrl}/api/v1/me/oauth-connections`, { headers });
      const { data } = (await list.json()) as { data: { id: string; client_name: string; status: string }[] };
      for (const connection of data.filter((c) => c.client_name === CLIENT_NAME && c.status === "active")) {
        await request.delete(`${env.apiUrl}/api/v1/me/oauth-connections/${connection.id}`, { headers });
      }
    }
  });

  test("none and read-only, by keyboard alone", async ({ page }) => {
    const state = { rows: [] as Row[] };
    await stubConnections(page, state);
    await loginViaUi(page);
    await openProtocol(page, await createProject(page, `E2E connect keys ${suffix()}`));
    const button = page.locator("#protocol-connect-button");
    const dialog = page.getByRole("dialog", { name: CONNECT });
    const control = (role: "button" | "link", name: string) => dialog.getByRole(role, { name, exact: true });
    const open = async () => {
      await tabTo(page, button, "Shift+Tab");
      await page.keyboard.press("Enter");
      await expect(dialog).toBeFocused();
    };
    const closeByEscape = async () => {
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(button).toBeFocused();
    };

    await open();
    await expect(connectionLine(dialog)).toContainText("None yet.");
    await tabTo(page, control("link", "Open Claude"));
    await tabTo(page, control("button", "Other ways to add it"));
    // Open from the start here: Claude reaches only an https address, and the local one is not.
    await expect(control("button", "Other ways to add it")).toHaveAttribute("aria-expanded", "true");
    await tabTo(page, control("button", "Copy address"));
    await tabTo(page, control("link", "Open the owner's page"));
    await tabTo(page, control("button", "Check the connection"));
    await tabTo(page, control("link", "Settings, Integrations"));
    await tabTo(page, control("button", "Close"));
    await closeByEscape();

    state.rows = [row("read")];
    await open();
    await expect(connectionLine(dialog)).toContainText("Claude can only read.");
    await tabTo(page, control("link", "Open Claude's connectors"));
    await tabTo(page, control("button", "Check the connection"));
    await tabTo(page, control("button", "Copy request: See what is missing"));
    await tabTo(page, control("button", "Connect Claude, or connect it again"));
    await tabTo(page, control("link", "Settings, Integrations"));
    await tabTo(page, control("button", "Close"));
    await closeByEscape();
  });

  test("the bar holds everything at each width", async ({ page, browser }) => {
    test.setTimeout(240_000);
    const state = { rows: [] as Row[] };
    await stubConnections(page, state);
    await loginViaUi(page);
    const projectId = await createProject(page, longName());
    await openProtocol(page, projectId);

    const widths = [360, 399, 400, 768, 1088, 1119, 1120, 1408, 1439, 1440, 1600];
    for (const width of widths) {
      await checkBar(page, width, { name: "start box", manager: true, total: false, versions: false, documentItems: false });
    }

    await setBarWidth(page, 1600);
    await startDocument(page);
    // Saved once, so that a reload still has a document; then edited, so that Save is in the bar.
    await page.getByRole("button", { name: "Save", exact: true }).click();
    const saving = page.getByRole("dialog", { name: "Save changes" });
    await saving.getByRole("button", { name: "Save", exact: true }).click();
    await expect(saving).toBeHidden();
    await page.getByLabel("Title", { exact: true }).fill("Unsaved title");
    const inDocument = { manager: true, total: true, versions: true, documentItems: true };
    for (const width of widths) {
      await checkBar(page, width, { name: "none", ...inDocument });
      await expect(page.locator("header").getByRole("button", { name: "Save", exact: true })).toBeVisible();
    }

    // The same page, connected: the check on tab focus is not available here, so the page is read again.
    state.rows = [row("read_write")];
    page.on("dialog", (dialog) => void dialog.accept());
    await setBarWidth(page, 1600);
    await page.reload();
    await expect(page.locator("#protocol-connect-button")).toHaveText("Connected");
    await page.getByLabel("Title", { exact: true }).fill("Unsaved title");
    for (const width of widths) await checkBar(page, width, { name: "connected", ...inDocument, connectLabel: "Claude connected" });

    // A touch screen: the buttons are larger.
    const touch = await browser.newContext({ baseURL: loadE2EEnv().frontendUrl, hasTouch: true, viewport: { width: 1600, height: 800 } });
    made.windows.add(touch);
    const finger = await touch.newPage();
    await stubConnections(finger, { rows: [] });
    await loginViaUi(finger);
    // A protocol an agent has written to many times: "Versions v100" is the widest the button gets.
    await finger.route(/\/api\/v1\/projects\/[0-9a-f-]{36}\/protocol$/, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { data: Record<string, unknown> };
      body.data.version = 100;
      await route.fulfill({ response, json: body });
    });
    await openProtocol(finger, projectId);
    expect(await finger.evaluate(() => matchMedia("(pointer: coarse)").matches), "a coarse pointer").toBe(true);
    await finger.getByLabel("Title", { exact: true }).fill("Unsaved title");
    for (const width of [400, 768, 1120, 1408, 1440]) await checkBar(finger, width, { name: "touch", ...inDocument });

    // A reviewer of the same project: Versions from 68rem, no Connect.
    const me = await reviewerId();
    await adminInsert("project_members", [{ project_id: projectId, user_id: me, role: "reviewer" }]);
    const context = await browser.newContext({ baseURL: loadE2EEnv().frontendUrl, viewport: { width: 1600, height: 800 } });
    made.windows.add(context);
    const reader = await context.newPage();
    await loginViaUiAs(reader, REVIEWER_B_EMAIL, FIXTURE_PASSWORD);
    await openProtocol(reader, projectId);
    await expect(reader.getByText("Only project managers can edit the protocol.")).toBeVisible();
    await checkBar(reader, 1088, { name: "reviewer", manager: false, total: true, versions: true, documentItems: true });
  });

  test("a phone: the menu opens it, no sideways scroll, 44px targets", async ({ browser }) => {
    test.slow();
    const context = await browser.newContext({
      baseURL: loadE2EEnv().frontendUrl,
      viewport: { width: 360, height: 740 },
      isMobile: true,
      hasTouch: true,
    });
    made.windows.add(context);
    const page = await context.newPage();
    const state = { rows: [] as Row[] };
    await stubConnections(page, state);
    await loginViaUi(page);
    const projectId = await createProject(page, `E2E connect phone ${suffix()}`);
    await openProtocol(page, projectId);
    await startDocument(page);
    const more = page.getByRole("button", { name: "More actions" });
    const dialog = page.getByRole("dialog", { name: CONNECT });

    for (const [rows, status] of [
      [[], "None yet."],
      [[row("read")], "Claude can only read."],
      [[row("read_write")], "Claude can read and edit."],
    ] as const) {
      state.rows = [...rows];
      await more.click();
      await settled(page);
      expect(await smallTargets(page, ['[role="menu"]']), `${status} menu`).toEqual([]);
      await page.getByRole("menuitem", { name: rows.length && rows[0].scope === "read_write" ? /^(Claude connected|Connect my Claude)$/ : CONNECT }).click();
      await expect(connectionLine(dialog)).toContainText(status);
      await settled(page);
      await expectNoSidewaysScroll(page, status);
      expect(await smallTargets(page, ['[role="dialog"]']), `${status} dialog`).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(more).toBeFocused();
    }
  });

  test("axe is clean in light and dark, in the three states and on the consent page", async ({ page }) => {
    test.slow();
    const state = { rows: [] as Row[] };
    await stubConnections(page, state);
    await loginViaUi(page);
    const projectId = await createProject(page, `E2E connect axe ${suffix()}`);
    const dialog = page.getByRole("dialog", { name: CONNECT });
    for (const [rows, status] of [
      [[], "None yet."],
      [[row("read")], "Claude can only read."],
      [[row("read_write")], "Claude can read and edit."],
    ] as const) {
      state.rows = [...rows];
      await page.goto(`${protocolUrl(projectId)}&connect=claude`);
      await expect(connectionLine(dialog)).toContainText(status, { timeout: 30_000 });
      await scanBoth(page, status, ['[role="dialog"]']);
    }

    await page.route("**/api/v1/oauth/requests/*", async (route) => {
      const response = await route.fetch();
      const data = {
        client_name: "Claude",
        redirect_host: "claude.ai",
        offers_write: true,
        offers_ai_run: true,
        requested_scopes: ["read", "write", "ai_run"],
        expires_at: "2027-03-01T10:00:00Z",
      };
      await route.fulfill({ response, status: 200, json: { ok: true, data } });
    });
    await page.goto("/oauth/consent?request=0f6b2f0e-6a0e-4b57-9a55-1b1b9d6a3c11");
    await expect(page.getByRole("checkbox", { name: "Edit project setup" })).toBeVisible();
    await scanBoth(page, "consent", ["main"]);
  });

  test("Methods shows the sentence", async ({ page }) => {
    await loginViaUi(page);
    const projectId = await createProject(page, `E2E connect methods ${suffix()}`);
    await page.route(/\/api\/v1\/projects\/[0-9a-f-]{36}\/(protocol|reporting\/methods)$/, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { data: Record<string, unknown> };
      if (route.request().url().endsWith("/protocol")) body.data.screening_began_at = "2026-11-20T10:00:00Z";
      else {
        body.data.eligibility_changes_after_screening = {
          count: 3,
          dates: ["2026-12-05T09:00:00Z", "2026-12-05T15:00:00Z", "2026-12-07T09:00:00Z"],
          recorded_from: "2026-12-04T09:00:00Z",
        };
      }
      await route.fulfill({ response, json: body });
    });
    await page.goto(`/projects/${projectId}?tab=prisma&reportingTab=methods`);
    await expect(
      page.getByText(
        "Changes to eligibility (criteria and PICOTS) after screening began: 3 changes, on Dec 5, 2026; Dec 7, 2026 (UTC). " +
          "Recording of changes began during Dec 4, 2026 (UTC); changes made before then were not recorded.",
      ),
    ).toBeVisible({ timeout: 30_000 });
  });
});

async function reviewerId(): Promise<string> {
  const env = loadE2EEnv();
  const response = await fetch(`${env.supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: env.supabaseAnonKey!, "Content-Type": "application/json" },
    body: JSON.stringify({ email: REVIEWER_B_EMAIL, password: FIXTURE_PASSWORD }),
  });
  if (!response.ok) throw new Error(`login(${REVIEWER_B_EMAIL}) failed: ${response.status}`);
  return ((await response.json()) as { user: { id: string } }).user.id;
}
