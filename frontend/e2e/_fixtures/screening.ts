/**
 * Reset for the screening flow's dedicated project, so the flow reruns on a
 * persisted database. Deleting the project's articles cascades their
 * screening assignments, decisions and rulings (the service role writes as
 * the table owner; no grant on the screening tables is needed); clearing
 * `settings` drops the reviewer-count choices and the AI visibility switch (`settings.screening`).
 * The project's AI pre-screen runs go after the articles: the articles' delete already cascaded the
 * suggestions (decisions reference them with NO ACTION, so they must go in that one statement), and
 * deleting the runs afterwards leaves nothing behind. The project's `studies` go first: they do not
 * cascade from articles, while their `study_reports` cascade from the study and from the article and
 * the overlap flags cascade from the articles (every FK of migration 0100 is ON DELETE CASCADE).
 * Clearing `settings` also resets the PRISMA reconciliation (`settings.reporting`). The articles come back with an
 * abstract, unenrolled, created one second apart in array order (Alpha oldest,
 * so the suggested keeper of its duplicate pair); the protocol lists exclusion
 * reasons (full text needs them) and Alpha carries a MAIN PDF while Gamma has none.
 */
import { ensureArticlePdfBytes, fixtureArticlePdfKey } from "./article-pdf";
import { SCREENING_ARTICLES, SCREENING_PROJECT_ID } from "./fixture-ids";
import { adminDelete, adminInsert, adminUpdate } from "./supabase-admin";

const ABSTRACTS: Record<(typeof SCREENING_ARTICLES)[number]["id"], string> = {
  "f00dc63a-6b47-42c3-8a93-af69eb28a1c6":
    "We trained a gradient-boosted model on ICU records to predict sepsis six hours before onset.",
  "f00dc63a-6b47-42c3-8a93-af69eb28a1c7":
    "A narrative review of nursing handover practices in surgical wards, without a predictive model.",
  "f00dc63a-6b47-42c3-8a93-af69eb28a1c8":
    "We trained a gradient-boosted model on ICU records to predict sepsis six hours before onset.",
  "f00dc63a-6b47-42c3-8a93-af69eb28a1c9":
    "A prospective cohort evaluating an early-warning score for sepsis in emergency departments.",
};

const [ALPHA] = SCREENING_ARTICLES;
const BASE_TIME_MS = Date.UTC(2026, 0, 1);

export async function resetScreeningProject(): Promise<void> {
  await adminDelete("studies", `project_id=eq.${SCREENING_PROJECT_ID}`);
  await adminDelete("articles", `project_id=eq.${SCREENING_PROJECT_ID}`);
  await adminDelete("screening_ai_runs", `project_id=eq.${SCREENING_PROJECT_ID}`);
  await adminUpdate("projects", `id=eq.${SCREENING_PROJECT_ID}`, {
    settings: {},
    eligibility_criteria: { inclusion: ["Adults"], exclusion: ["Wrong population", "Wrong outcome"] },
  });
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
}
