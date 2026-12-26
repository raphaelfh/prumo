/**
 * Reset for the screening flow's dedicated project, so the flow reruns on a
 * persisted database. Deleting the project's articles cascades their
 * screening assignments, decisions and rulings (the service role writes as
 * the table owner; no grant on the screening tables is needed).
 * `screening_policies` (who decides) is append-only and refuses the service role's DELETE, so the
 * project itself is deleted, which cascades it, and put back with its members; clearing `settings`
 * drops the AI visibility switch (`settings.screening`).
 * The project's AI pre-screen runs go after the articles: the articles' delete already cascaded the
 * suggestions (decisions reference them with NO ACTION, so they must go in that one statement), and
 * deleting the runs afterwards leaves nothing behind. The project's `studies` go first: they do not
 * cascade from articles, while their `study_reports` cascade from the study and from the article and
 * the overlap flags cascade from the articles (every FK of migration 0100 is ON DELETE CASCADE).
 * Clearing `settings` also resets the PRISMA reconciliation (`settings.reporting`). The articles come back with an
 * abstract (the database puts each in title/abstract screening; nothing has begun), created one
 * second apart in array order (Alpha oldest, so the suggested keeper of its duplicate pair); the protocol lists exclusion
 * reasons (full text needs them) and Alpha carries a MAIN PDF while Gamma has none.
 * CI has no Celery worker, so what a duplicate check would leave is written here: the
 * waiting pair (its old row went with the articles) and a `done` check on today's rules,
 * without which the Screening tab would ask for a check that never ends. The `seed*` functions
 * write what a later check would add.
 */
import { randomUUID } from "node:crypto";

import { ensureArticlePdfBytes, fixtureArticlePdfKey } from "./article-pdf";
import { SCREENING_ARTICLES, SCREENING_PROJECT_ID } from "./fixture-ids";
import { adminDelete, adminInsert, adminSelect } from "./supabase-admin";

const ABSTRACTS: Record<(typeof SCREENING_ARTICLES)[number]["id"], string> = {
  "f00dc63a-6b47-42c3-8a93-af69eb28a1c6":
    "We trained a gradient-boosted model on ICU records to predict sepsis six hours before onset.",
  "f00dc63a-6b47-42c3-8a93-af69eb28a1c7":
    "A narrative review of nursing handover practices in surgical wards, without a predictive model.",
  "f00dc63a-6b47-42c3-8a93-af69eb28a1c8":
    "We trained a gradient-boosted model on ICU records to predict sepsis six hours before onset.",
  "f00dc63a-6b47-42c3-8a93-af69eb28a1c9":
    "A prospective cohort evaluating an early-warning score for sepsis in emergency departments.",
  "f00dc63a-6b47-42c3-8a93-af69eb28a1ca":
    "A retrospective validation of a sepsis alert across three hospital wards.",
};

const [ALPHA, BETA, GAMMA, ALPHA_DUPLICATE, DELTA] = SCREENING_ARTICLES;
/** `RULE_VERSION` of backend/app/services/duplicate_rules.py. */
const RULE_VERSION = 2;
const BASE_TIME_MS = Date.UTC(2026, 0, 1);

export async function resetScreeningProject(): Promise<void> {
  await adminDelete("studies", `project_id=eq.${SCREENING_PROJECT_ID}`);
  await adminDelete("articles", `project_id=eq.${SCREENING_PROJECT_ID}`);
  await adminDelete("screening_ai_runs", `project_id=eq.${SCREENING_PROJECT_ID}`);
  await recreateProject();
  await adminInsert(
    "articles",
    SCREENING_ARTICLES.map((article, index) => ({
      id: article.id,
      project_id: SCREENING_PROJECT_ID,
      title: article.title,
      abstract: ABSTRACTS[article.id],
      pmid: "pmid" in article ? article.pmid : null,
      created_at: new Date(BASE_TIME_MS + index * 1000).toISOString(),
    })),
  );
  await adminInsert("article_files", [
    {
      project_id: SCREENING_PROJECT_ID,
      article_id: ALPHA.id,
      file_type: "pdf",
      file_role: "MAIN",
      storage_key: fixtureArticlePdfKey(ALPHA.id),
      original_filename: "e2e-screening-alpha.pdf",
    },
  ]);
  await ensureArticlePdfBytes(ALPHA.id);
  await adminDelete("article_duplicate_checks", `project_id=eq.${SCREENING_PROJECT_ID}`);
  await seedPairs([[ALPHA_DUPLICATE.id, ALPHA.id, "pmid"]]);
  const checkedAt = new Date().toISOString();
  await adminInsert("article_duplicate_checks", [
    {
      project_id: SCREENING_PROJECT_ID,
      status: "done",
      requested_at: checkedAt,
      started_at: checkedAt,
      finished_at: checkedAt,
      rule_version: RULE_VERSION,
    },
  ]);
}

/** Waiting pairs, as `[copy, kept, why]`. */
async function seedPairs(pairs: Array<[copy: string, kept: string, label: "pmid" | "title"]>): Promise<void> {
  await adminInsert(
    "article_duplicate_pairs",
    pairs.map(([copy, kept, label]) => ({
      id: randomUUID(), // the table has no database default
      project_id: SCREENING_PROJECT_ID,
      article_id: copy,
      kept_article_id: kept,
      certain: label === "pmid",
      label,
      score: label === "pmid" ? 0.6 : 0.8,
    })),
  );
}

/** Gamma looks like Alpha's copy and not like Alpha: one group of three. */
export async function seedChain(): Promise<void> {
  await seedPairs([[GAMMA.id, ALPHA_DUPLICATE.id, "title"]]);
}

/** Every other record looks like Alpha: one group of five, wider than any window here. */
export async function seedWideGroup(): Promise<void> {
  await seedPairs([BETA, GAMMA, DELTA].map((copy) => [copy.id, ALPHA.id, "title"]));
}

/** Alpha's copy selected outside prumo, which its removal would undo. */
export async function seedCopySelected(): Promise<void> {
  const [owner] = await adminSelect<{ user_id: string }>(
    "project_members",
    `project_id=eq.${SCREENING_PROJECT_ID}&role=eq.manager&select=user_id`,
  );
  await adminInsert("external_selections", [
    {
      id: randomUUID(),
      project_id: SCREENING_PROJECT_ID,
      article_id: ALPHA_DUPLICATE.id,
      source: "Hand search",
      created_by: owner.user_id,
    },
  ]);
}

async function recreateProject(): Promise<void> {
  const [project] = await adminSelect("projects", `id=eq.${SCREENING_PROJECT_ID}`);
  const members = await adminSelect("project_members", `project_id=eq.${SCREENING_PROJECT_ID}`);
  await adminDelete("projects", `id=eq.${SCREENING_PROJECT_ID}`);
  await adminInsert("projects", [
    {
      ...project,
      settings: {},
      eligibility_criteria: { inclusion: ["Adults"], exclusion: ["Wrong population", "Wrong outcome"] },
    },
  ]);
  await adminInsert("project_members", members);
}

/** The verdict a check writes when a rule removes Alpha's copy: a rule as author, no person. */
export async function seedRuleRemoval(): Promise<void> {
  await adminInsert("article_duplicate_verdicts", [
    {
      project_id: SCREENING_PROJECT_ID,
      article_id: ALPHA_DUPLICATE.id,
      kept_article_id: ALPHA.id,
      verdict: "duplicate",
      basis: "pmid",
      rule: "pmid",
      rule_version: RULE_VERSION,
      score: 0.6,
    },
  ]);
}
