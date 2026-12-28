/**
 * PubMed and MeSH as the test answers them. The strategy and the protocol are the real API: only the
 * routes that would ask NCBI are answered here, and any other route that would leave this machine
 * (a register, a model, the import of a run) fails the test.
 */
import { expect, type Page, type Route } from "@playwright/test";

import type { components } from "../../types/api/schema";
import { onlyThisMachine } from "./draft-route";
import type { Seat } from "./protocol-final";
import { readStrategy, SECOND_TERM, TERM } from "./search-planning";
import { adminInsert } from "./supabase-admin";

type Schemas = components["schemas"];
type Check = Schemas["PubmedCheckRead"];
type Started = Schemas["SearchStarted"];
type Counts = Schemas["TermCountsRead"];
type ConceptCounts = Schemas["ConceptCounts"];
type ConceptAsked = Schemas["ConceptCountsRequest"];
type Known = Schemas["KnownArticlesRead"];
type Headings = Schemas["MeshHeadingsRead"];
type Records = Schemas["PubmedRecordsRead"];
type RecordsBody = Schemas["PubmedRecordsQuery"];

/**
 * What the real run and its worker leave once every record is in: the search with the strategy it ran, its
 * import and one article for each record. So the list of searches and PRISMA are the real API's.
 */
export async function storeRun(
  seat: Seat,
  { query_text, strategy_version }: Pick<Schemas["PubmedRunQuery"], "query_text" | "strategy_version">,
  count: number,
): Promise<string> {
  const { document } = await readStrategy(seat);
  const person = JSON.parse(Buffer.from(seat.token.split(".")[1], "base64url").toString()).sub as string;
  const now = new Date().toISOString();
  const pmids = Array.from({ length: count }, (_, index) => String(40_000_001 + index));
  const own = { project_id: seat.projectId };
  const [{ id }] = await adminInsert<{ id: string }>("search_runs", [
    {
      ...own,
      created_by: person,
      source: "pubmed",
      kind: "database",
      searched_on: now.slice(0, 10),
      query_text,
      query_origin: "run_here",
      reported_count: count,
      found_ids: pmids,
      strategy_snapshot: { row_version: strategy_version, document, protocol_version: null },
    },
  ]);
  const [run] = await adminInsert<{ id: string }>("article_sync_runs", [
    {
      ...own,
      requested_by_user_id: person,
      started_at: now,
      completed_at: now,
      status: "completed",
      source: "pubmed",
      total_received: count,
      persisted: count,
      search_run_id: id,
    },
  ]);
  const articles = await adminInsert<{ id: string; pmid: string }>(
    "articles",
    pmids.map((pmid) => ({ ...own, title: `Record ${pmid}`, pmid, ingestion_source: "pubmed" })),
  );
  await adminInsert(
    "article_sync_events",
    articles.map((article) => ({
      ...own,
      article_id: article.id,
      sync_run_id: run.id,
      source_record_id: article.pmid,
      event_payload: { pmid: article.pmid },
      status: "inserted",
      processed_at: now,
    })),
  );
  return id;
}

/** What the count is when a test does not say. */
export const TOTAL = 1234;

/**
 * Ten records of the page asked. A title says its number and order, so that a new list is told from
 * the one before. The first has an abstract in sections, the fourth none, any other one of its own; the
 * third has a title of 300 characters that ends in a word of 180. The first title holds the first term
 * twice and the second term once, the fifth has markup beside the second term, and the others hold neither.
 */
function tenRecords({ order, page = 0 }: RecordsBody, count: number): Records {
  const word = "x".repeat(180);
  const filler = "a very long title ".repeat(20);
  return {
    count,
    not_shown: 0,
    records: Array.from({ length: 10 }, (_, index) => {
      const n = page * 10 + index + 1;
      const name = `Record ${n}, ${order} order`;
      const long = `${`${name}: ${filler}`.slice(0, 300 - 1 - word.length)} ${word}`;
      const titles: Record<number, string> = {
        0: `${name}: ${TERM} after ${TERM} in a ${SECOND_TERM}`,
        2: long,
        4: `${name}: <i>Vombatus</i> & a ${SECOND_TERM}`,
      };
      return {
        pmid: String(40_000_000 + n),
        title: titles[index] ?? name,
        journal: "Journal of Test Animals",
        year: 2024,
        doi: `10.1000/test.${n}`,
        mesh: ["Animals", "Telemetry"],
        abstract:
          index === 3
            ? null
            : index === 0
              ? `BACKGROUND: Fish were watched by ${TERM}.\nMETHODS: They were counted twice by ${TERM}.`
              : `One plain paragraph of record ${n}.`,
      };
    }),
  };
}

/** Routes that reach outside and that no test of the Search view asks for. A read of the suggestions reaches no model. */
const OUTSIDE = [
  "**/api/v1/projects/*/searches/clinicaltrials**",
  "**/api/v1/projects/*/searches/clinicaltrials/**",
  "**/api/v1/projects/*/searches/*/import",
  "**/api/v1/projects/*/imports/pubmed",
  // Those of PubMed the test answers are added below: any other fails.
  "**/api/v1/projects/*/searches/pubmed/**",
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

/**
 * `runs`, `checks`, `records` and `concepts` hold what the page sent, in order. A run is stored with its
 * import ended (`storeRun`), so give it a small `count`.
 */
export async function pubmedRoute(
  page: Page,
  {
    count = TOTAL,
    records,
    concept = () => ({ count: 500, without: 300 }),
    known = () => [],
  }: {
    count?: number;
    records?: (body: RecordsBody) => Records;
    concept?: (id: string) => ConceptCounts;
    known?: () => Known["articles"];
  } = {},
) {
  await onlyThisMachine(page);
  const asked = {
    runs: [] as Schemas["PubmedRunQuery"][],
    checks: [] as string[],
    records: [] as RecordsBody[],
    concepts: [] as ConceptAsked[],
  };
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
  await page.route("**/api/v1/projects/*/searches/pubmed/records", async (route) => {
    const body = route.request().postDataJSON() as RecordsBody;
    asked.records.push(body);
    await answer(route, records?.(body) ?? tenRecords(body, count));
  });
  await page.route("**/api/v1/projects/*/searches/pubmed", async (route) => {
    const request = route.request();
    const body = request.postDataJSON() as Schemas["PubmedRunQuery"];
    asked.runs.push(body);
    const projectId = /\/projects\/([^/]+)\//.exec(request.url())![1];
    const token = (await request.headerValue("authorization"))!.replace(/^Bearer /, "");
    const id = await storeRun({ page, projectId, token }, body, count);
    // Nothing is left to track.
    await answer(route, { search_id: id, sync_run_id: null, count, import_status: null } satisfies Started, 202);
  });
  await page.route("**/api/v1/projects/*/search-strategy/term-counts", async (route) => {
    const { terms } = route.request().postDataJSON() as Schemas["TermCountsRequest"];
    await answer(route, { counts: terms.map(() => ({ count, skipped: false, status: "counted" })) } satisfies Counts);
  });
  await page.route("**/api/v1/projects/*/search-strategy/concept-counts", async (route) => {
    const body = route.request().postDataJSON() as ConceptAsked;
    asked.concepts.push(body);
    await answer(route, concept(body.concept_id) satisfies ConceptCounts);
  });
  await page.route("**/api/v1/projects/*/search-strategy/known-articles", (route) =>
    answer(route, { articles: known(), checked_at: new Date().toISOString() } satisfies Known),
  );
  // No heading is found, so none is ever read.
  await page.route("**/api/v1/projects/*/search-strategy/mesh/search", (route) => answer(route, { headings: [] } satisfies Headings));
  return asked;
}
