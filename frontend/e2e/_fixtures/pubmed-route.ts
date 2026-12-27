/**
 * PubMed and MeSH as the test answers them. The strategy and the protocol are the real API: only the
 * routes that would ask NCBI are answered here, and any other route that would leave this machine
 * (a register, a model, the import of a run) fails the test.
 */
import { expect, type Page, type Route } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { onlyThisMachine } from "./draft-route";

type Schemas = components["schemas"];
type Check = Schemas["PubmedCheckRead"];
type Started = Schemas["SearchStarted"];
type Counts = Schemas["TermCountsRead"];
type Known = Schemas["KnownArticlesRead"];
type Headings = Schemas["MeshHeadingsRead"];

/** What the count is when a test does not say. */
export const TOTAL = 1234;

/** Routes that reach outside and that no test of the Search view asks for. A read of the suggestions reaches no model. */
const OUTSIDE = [
  "**/api/v1/projects/*/searches/clinicaltrials**",
  "**/api/v1/projects/*/searches/clinicaltrials/**",
  "**/api/v1/projects/*/searches/*/import",
  "**/api/v1/projects/*/imports/pubmed",
  "**/api/v1/projects/*/search-strategy/concept-counts",
  "**/api/v1/projects/*/search-strategy/suggestions",
  "**/api/v1/projects/*/search-strategy/mesh/**",
  // The AI draft of the protocol.
  "**/api/v1/projects/*/protocol/draft",
];

async function answer(route: Route, data: unknown, status = 200): Promise<void> {
  const headers = {
    "access-control-allow-origin": (await route.request().headerValue("origin")) ?? "*",
    "access-control-allow-credentials": "true",
  };
  await route.fulfill({ status, headers, json: { ok: true, data, trace_id: "e2e" } });
}

/** `runs` and `checks` hold what the page sent, in order. A run is stored nowhere: its import has nothing to track. */
export async function pubmedRoute(page: Page, { count = TOTAL }: { count?: number } = {}) {
  await onlyThisMachine(page);
  const asked = { runs: [] as Schemas["PubmedRunQuery"][], checks: [] as string[] };
  // The route added last is asked first: these are what is left over.
  for (const outside of OUTSIDE) {
    await page.route(outside, async (route) => {
      const request = route.request();
      if (request.method() === "GET") return route.fallback();
      expect.soft(new URL(request.url()).pathname, "a request that leaves this machine").toBe("");
      await route.abort();
    });
  }
  await page.route("**/api/v1/projects/*/searches/pubmed/check", async (route) => {
    asked.checks.push(route.request().postDataJSON().query_text);
    await answer(route, { count, limit: 10_000, reading: "", skipped: [], warnings: [] } satisfies Check);
  });
  await page.route("**/api/v1/projects/*/searches/pubmed", async (route) => {
    asked.runs.push(route.request().postDataJSON());
    await answer(route, { search_id: crypto.randomUUID(), sync_run_id: null, count, import_status: null } satisfies Started, 202);
  });
  await page.route("**/api/v1/projects/*/search-strategy/term-counts", async (route) => {
    const { terms } = route.request().postDataJSON() as Schemas["TermCountsRequest"];
    await answer(route, { counts: terms.map(() => ({ count, skipped: false, status: "counted" })) } satisfies Counts);
  });
  await page.route("**/api/v1/projects/*/search-strategy/known-articles", (route) =>
    answer(route, { articles: [], checked_at: new Date().toISOString() } satisfies Known),
  );
  // No heading is found, so none is ever read.
  await page.route("**/api/v1/projects/*/search-strategy/mesh/search", (route) => answer(route, { headings: [] } satisfies Headings));
  return asked;
}
