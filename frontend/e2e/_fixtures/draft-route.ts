/**
 * What the protocol draft flows share: the draft route, answered by the test, and the way to the box
 * and through it by keyboard. No model runs, in any case that goes through `draftRoute`.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Locator, type Page } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { authHeaders } from "./api";
import { createTraceId, loadE2EEnv } from "./env";
import { settled } from "./settled";

type Draft = components["schemas"]["ProtocolDraftRead"];
type State = components["schemas"]["ProtocolDraftState"];
type Start = components["schemas"]["ProtocolDraftStart"];
export type Candidate = components["schemas"]["ProtocolDraftCandidate"];

export const DRAFTED = { review_title: "Drafted title", condition_studied: "Heart failure" };

/**
 * The draft route of one page, answered from `state`, which a test changes as the run goes on. A
 * start is recorded and answered as the server does: its draft running, under its request id, or the
 * refusal that `refuse` holds for the next one.
 */
export async function draftRoute(page: Page, { asks = false } = {}) {
  // Nothing leaves this machine: no AI model, no outside site.
  await page.route(/^https?:\/\/(?!(127\.0\.0\.1|localhost)[:/])/, (route) => route.abort());
  const server = {
    state: { ...(asks ? { asks } : {}), engine_problem: null, engine: null, limit_until: null, draft: null, kept: null } as State,
    /** The idea of the latest start that sent a text: what a later state gives back. */
    idea: "",
    posts: [] as Start[],
    refuse: null as { status: number; code: string } | null,
    /** The latest start's draft, ended as given. */
    end(over: Partial<Draft>) {
      server.state = { ...server.state, draft: { ...server.state.draft!, ...over } };
    },
    /** The latest start's draft, ended with these questions. */
    ask(candidates: Candidate[]) {
      const ask = { draft_id: server.state.draft!.id, candidates, version: 0 };
      server.end({ status: "asked", reading: false, input_text: server.idea, ask });
    },
    /** A draft from one of `asked`'s questions that gave nothing back: the server offers them again. */
    failChoice(asked: Draft["ask"]) {
      server.end({ status: "failed", error_code: "TIMEOUT", input_text: server.idea, ask: asked });
    },
    /** As if this idea had been sent and asked before the page was opened. */
    seed(idea: string, candidates: Candidate[]) {
      server.idea = idea;
      server.state = { ...server.state, draft: draftOf({ request_id: crypto.randomUUID(), text: idea, kind: "ask" }) };
      server.ask(candidates);
    },
  };
  /** A running draft, as the server answers a start. */
  function draftOf(start: Start): Draft {
    const source = start.choice || (start.text ?? "").length < 1000 ? "idea" : "protocol";
    const kind = start.kind ?? "draft";
    return {
      id: crypto.randomUUID(),
      request_id: start.request_id,
      status: "running",
      source,
      mine: true,
      author_name: "E2E Owner",
      created_at: new Date().toISOString(),
      error_code: null,
      version: null,
      filled: [],
      skipped: [],
      input_text: null,
      // The previous API says neither.
      ...(asks ? { kind, reading: kind === "ask" && source === "idea" } : {}),
    };
  }
  await page.route("**/api/v1/projects/*/protocol/draft", async (route) => {
    const request = route.request();
    const headers = {
      "access-control-allow-origin": (await request.headerValue("origin")) ?? "*",
      "access-control-allow-credentials": "true",
    };
    const posted = request.method() === "POST";
    if (posted) {
      const start = request.postDataJSON() as Start;
      server.posts.push(start);
      const refusal = server.refuse;
      server.refuse = null;
      if (refusal) {
        const error = { code: refusal.code, message: "Refused" };
        await route.fulfill({ status: refusal.status, headers, json: { ok: false, error, trace_id: "e2e" } });
        return;
      }
      server.idea = start.text ?? server.idea;
      server.state = { ...server.state, draft: draftOf(start) };
    }
    await route.fulfill({ status: posted ? 202 : 200, headers, json: { ok: true, data: server.state, trace_id: "e2e" } });
  });
  return server;
}

/** What the run does when it succeeds, written through the real save; then the draft is done. */
export async function finishDraft(page: Page, server: Awaited<ReturnType<typeof draftRoute>>, token: string, projectId: string): Promise<void> {
  const url = `${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/protocol`;
  const headers = authHeaders(token, createTraceId("e2e-draft"));
  const read = await page.request.get(url, { headers });
  expect(read.ok(), await read.text()).toBe(true);
  const base = (await read.json()).data.base_version;
  const saved = await page.request.patch(url, { headers, data: { base_version: base, fields: DRAFTED } });
  expect(saved.ok(), await saved.text()).toBe(true);
  server.end({ status: "done", version: (await saved.json()).data.version, filled: Object.keys(DRAFTED) });
}

export async function openProtocol(page: Page): Promise<void> {
  // A cold dev server compiles the project route on its first visit.
  await expect(page.getByTestId("app-shell").getByRole("button", { name: /^Research question/ })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("g");
  await page.keyboard.press("p");
  await expect(page).toHaveURL(/tab=protocol/);
}

/** Press Tab until the target has focus: the way a keyboard user gets there. */
export async function tabTo(page: Page, target: Locator): Promise<void> {
  await expect(target).toBeEnabled();
  for (let presses = 0; presses < 80; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target, "Tab never reached it").toBeFocused();
}

export const box = (page: Page): Locator => page.getByLabel("Your question or idea");
export const draftButton = (page: Page): Locator => page.getByRole("button", { name: "Draft my protocol" });
export const waitLine = (page: Page): Locator => page.getByRole("status").filter({ hasText: "Drafting your protocol." });
export const doneLine = (page: Page): Locator => page.getByRole("status").filter({ hasText: "Drafted with AI: 2 fields." });

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** The page's own surface; the rail around it is the shell's. */
export const PAGE = ["main", "header"];
export const DIALOG = ["[role='dialog']"];
export const LIST = ["[role='listbox']"];

/** What axe finds under these roots, as readable lines. */
export async function violations(page: Page, roots: string[]): Promise<string[]> {
  let builder = new AxeBuilder({ page });
  for (const root of roots) builder = builder.include(root);
  // A review type is named by its label alone, and the line under it is its description. This rule
  // wants every visible word of an option in its name, so it is left out for the list only.
  if (roots === LIST) builder = builder.disableRules(["label-content-name-mismatch"]);
  const result = await builder.withTags(AXE_TAGS).analyze();
  return result.violations.map(
    (violation) => `${violation.id}: ${violation.nodes.map((node) => `${node.target.join(" ")} ${node.failureSummary ?? ""}`).join(" | ")}`,
  );
}

export async function setTheme(page: Page, scheme: "light" | "dark"): Promise<void> {
  await page.emulateMedia({ colorScheme: scheme });
  if (scheme === "dark") await expect(page.locator("html")).toHaveClass(/\bdark\b/);
  else await expect(page.locator("html")).not.toHaveClass(/\bdark\b/);
  await settled(page);
}
