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
import { made } from "./new-project";

type Draft = components["schemas"]["ProtocolDraftRead"];
type State = components["schemas"]["ProtocolDraftState"];
type Start = components["schemas"]["ProtocolDraftStart"];
export type Candidate = components["schemas"]["ProtocolDraftCandidate"];
type ErrorCode = NonNullable<Draft["error_code"]>;
/** Field values by the page's keys, `protocol_metadata.review_question`. */
export type Fields = Record<string, unknown>;

export const DRAFTED = { review_title: "Drafted title", condition_studied: "Heart failure" };

/** Three questions an idea could mean. */
export const CANDIDATES: Candidate[] = [
  {
    question: "In adults with type 2 diabetes, does telehealth lower HbA1c more than usual care?",
    review_type: "interventional",
    condition: "type 2 diabetes",
    keywords: ["telehealth", "telemedicine"],
    choose_if: "whether remote care works better than clinic visits.",
    assumes: "that trials comparing the two exist.",
  },
  {
    question: "How do adults with diabetes experience care delivered at a distance?",
    review_type: "qualitative",
    condition: "diabetes",
    keywords: ["telehealth", "patient experience"],
    choose_if: "what people find hard or helpful about it.",
    assumes: "that interview studies were published.",
  },
  {
    question: "What has been studied about telehealth for diabetes, and where are the gaps?",
    review_type: "scoping",
    condition: "diabetes",
    keywords: ["telehealth"],
    choose_if: "a map of the field before narrowing it.",
    assumes: "that the field is broad and mixed.",
  },
];

/** A 400-character question, and words no line can hold. */
export const LONG_WORD = "Pneumonoultramicroscopicsilicovolcanoconiosis".repeat(4);
export const LONG_CANDIDATES: Candidate[] = CANDIDATES.map((candidate, index) => ({
  ...candidate,
  question: `${index + 1} ${LONG_WORD} ${"does remote monitoring change outcomes for adults ".repeat(8)}`.slice(0, 399) + "?",
  condition: LONG_WORD,
  keywords: [LONG_WORD, "telehealth"],
  choose_if: `${LONG_WORD} matters to you.`,
  assumes: `that ${LONG_WORD} was measured.`,
}));

/** Nothing leaves this machine: no AI model, no outside site. */
export async function onlyThisMachine(page: Page): Promise<void> {
  made.routed.add(page);
  await page.route(/^https?:\/\/(?!(127\.0\.0\.1|localhost)[:/])/, (route) => route.abort());
}

/**
 * The draft route of one page, answered from `state`, which a test changes as the run goes on. A
 * start is recorded and answered as the server does: its draft running, under its request id, or the
 * refusal that `refuse` holds for the next one. With `marks` false the page's reads answer as the
 * API did before the final mark: no `marks` key; with `word` false, as before the Word file: no
 * `word` key.
 */
export async function draftRoute(page: Page, { asks = false, marks = true, word = true } = {}) {
  await onlyThisMachine(page);
  const server = {
    state: { ...(asks ? { asks } : {}), engine_problem: null, engine: null, limit_until: null, draft: null, kept: null } as State,
    /** The idea of the latest start that sent a text: what a later state gives back. */
    idea: "",
    posts: [] as Start[],
    refuse: null as { status: number; code: string; details?: Record<string, string> } | null,
    /** The text an AI draft wrote: the protocol read marks a field while it still holds it. */
    written: {} as Fields,
    /** What was offered before a redraw took the offer away. */
    held: null as State["again"],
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
    /** The caller's idea draft wrote version `version`: another question may be tried. */
    offer(idea: string, version: number, filled: string[]) {
      server.idea = idea;
      const draft = draftOf({ request_id: crypto.randomUUID(), text: idea, kind: "ask" });
      server.state = {
        ...server.state,
        draft: { ...draft, status: "done", reading: false, version, filled },
        again: { draft_id: draft.id, version, idea, ask: null, questions_until: null },
      };
    },
    /** The running suggestion, answered. */
    suggested(candidates: Candidate[]) {
      const { id } = server.state.draft!;
      const again = server.state.again!;
      server.end({ status: "asked", reading: false });
      server.state = { ...server.state, again: { ...again, ask: { draft_id: id, candidates, version: again.version } } };
    },
    /** The running suggestion or redraw, ended with nothing written; the offer stays. */
    failAgain(code: ErrorCode) {
      server.end({ status: "failed", reading: false, error_code: code });
      server.state = { ...server.state, again: server.state.again ?? server.held };
    },
    /** A redraw refused at its write for what the protocol now is: the offer is gone and the idea comes back. */
    endOffer(code: ErrorCode) {
      server.end({ status: "failed", reading: false, error_code: code, input_text: server.idea });
      server.state = { ...server.state, again: null };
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
      ...(start.again ? { replaces: kind !== "suggest" } : {}),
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
        const error = { code: refusal.code, message: "Refused", details: refusal.details };
        await route.fulfill({ status: refusal.status, headers, json: { ok: false, error, trace_id: "e2e" } });
        return;
      }
      server.idea = start.text ?? server.idea;
      const offered = server.state.again;
      server.state = { ...server.state, draft: draftOf(start) };
      if (offered) {
        server.held = { ...offered, idea: server.idea };
        // While my own suggestion runs the offer stays; a redraw takes it until it ends.
        server.state.again = start.kind === "suggest" ? server.held : null;
      }
    }
    await route.fulfill({ status: posted ? 202 : 200, headers, json: { ok: true, data: server.state, trace_id: "e2e" } });
  });
  // Only the worker writes as the AI, and none runs: the real answer, marked here.
  await page.route("**/api/v1/projects/*/protocol", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.ok && body.data?.document) {
      const marked = Object.entries(server.written).filter(([key, value]) => valueAt(body.data.document, key) === value);
      body.data.ai_fields = [...new Set([...body.data.ai_fields, ...marked.map(([key]) => key)])];
    }
    if (!marks && body.data) delete body.data.marks;
    if (!word && body.data) delete body.data.word;
    await route.fulfill({ response, json: body });
  });
  if (!marks) {
    await page.route(/\/api\/v1\/projects\/[0-9a-f-]{36}\/protocol\/versions(\?|$)/, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      if (body.data) delete body.data.marks;
      await route.fulfill({ response, json: body });
    });
  }
  return server;
}

const valueAt = (document: unknown, key: string): unknown =>
  key.split(".").reduce<unknown>((at, part) => (at as Fields | undefined)?.[part], document);

/** The real save, by the page's keys; returns the version it made. */
export async function saveFields(page: Page, token: string, projectId: string, fields: Fields): Promise<number> {
  const url = `${loadE2EEnv().apiUrl}/api/v1/projects/${projectId}/protocol`;
  const headers = authHeaders(token, createTraceId("e2e-draft"));
  const read = await page.request.get(url, { headers });
  expect(read.ok(), await read.text()).toBe(true);
  const base = (await read.json()).data.base_version;
  const nested: Fields = {};
  for (const [key, value] of Object.entries(fields)) {
    const parts = key.split(".");
    const last = parts.pop()!;
    let at = nested;
    for (const part of parts) at = (at[part] ??= {}) as Fields;
    at[last] = value;
  }
  const saved = await page.request.patch(url, { headers, data: { base_version: base, fields: nested } });
  expect(saved.ok(), await saved.text()).toBe(true);
  return (await saved.json()).data.version;
}

/** What the run does when it succeeds, written through the real save; then the draft is done. */
export async function finishDraft(
  page: Page,
  server: Awaited<ReturnType<typeof draftRoute>>,
  token: string,
  projectId: string,
  fields: Fields = DRAFTED,
): Promise<void> {
  Object.assign(server.written, fields);
  const version = await saveFields(page, token, projectId, fields);
  server.end({ status: "done", version, filled: Object.keys(fields) });
}

/** A redraw that wrote, leaving `kept`: done, and another question may be tried from it. */
export async function finishRedraw(
  page: Page,
  server: Awaited<ReturnType<typeof draftRoute>>,
  token: string,
  projectId: string,
  fields: Fields,
  kept: string[] = [],
): Promise<void> {
  await finishDraft(page, server, token, projectId, fields);
  const { id, version } = server.state.draft!;
  server.end({ kept_fields: kept });
  server.state = { ...server.state, again: { draft_id: id, version: version!, idea: server.idea, ask: null, questions_until: null } };
}

export async function openProtocol(page: Page): Promise<void> {
  // A cold dev server compiles the project route on its first visit.
  await expect(page.getByTestId("app-shell").getByRole("button", { name: /^Research question/ })).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("g");
  await page.keyboard.press("p");
  await expect(page).toHaveURL(/tab=protocol/);
}

/** Press Tab (or Shift+Tab) until the target has focus: the way a keyboard user gets there. */
export async function tabTo(page: Page, target: Locator, key: "Tab" | "Shift+Tab" = "Tab"): Promise<void> {
  await expect(target).toBeEnabled();
  // Only a guard against no end: the document of a protocol alone has about 80 stops.
  for (let presses = 0; presses < 150; presses++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press(key);
  }
  await expect(target, `${key} never reached it`).toBeFocused();
}

export const box = (page: Page): Locator => page.getByLabel("Your question or idea");
export const draftButton = (page: Page): Locator => page.getByRole("button", { name: "Draft my protocol" });
export const waitLine = (page: Page): Locator => page.getByRole("status").filter({ hasText: "Drafting your protocol." });
export const doneLine = (page: Page): Locator => page.getByRole("status").filter({ hasText: "Drafted with AI: 2 fields." });

const AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
/** The page's own surface; the rail around it is the shell's. */
export const PAGE = ["main", "header"];
export const DIALOG = ["[role='dialog']"];
export const ALERT = ["[role='alertdialog']"];
export const MENU = ["[role='menu']"];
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
