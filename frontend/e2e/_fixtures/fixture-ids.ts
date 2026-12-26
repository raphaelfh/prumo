/**
 * Canonical, committed E2E fixture identities — the single source of truth.
 * Non-personal and deterministic so the suite self-provisions with zero
 * manual setup. User UUIDs are NOT pinned (Supabase generates them on
 * admin-create); only project/article IDs are fixed because tests reference
 * them directly via env. Passwords/keys here are LOCAL-ONLY test values.
 */
export const FIXTURE_PASSWORD = "E2eFixture!Pass123";

export const OWNER_EMAIL = "e2e-owner@prumo.test";
export const REVIEWER_B_EMAIL = "e2e-reviewer-b@prumo.test";
export const REVIEWER_C_EMAIL = "e2e-reviewer-c@prumo.test";
/** A member of the screening project who may only read. */
export const VIEWER_EMAIL = "e2e-viewer@prumo.test";

/**
 * Deterministic display names (profiles.full_name), set by ensureFixtures.
 * Name-based locators depend on these: the compare table's reviewer labels,
 * the AI-trace button ("AI used by {name}"), and the run-group "Run by
 * {name}" headers all render full_name — an empty full_name degrades to a
 * dynamic "Reviewer <hex>" fallback no locator can target.
 */
export const OWNER_NAME = "E2E Owner";
export const REVIEWER_B_NAME = "E2E Reviewer Bela";
export const REVIEWER_C_NAME = "E2E Reviewer Cora";
export const VIEWER_NAME = "E2E Viewer Vera";

/** Main project the extraction/HITL/QA tests operate on (CHARMS imported). */
export const PROJECT_ID = "5b9d8976-6da5-45e4-84a5-380a40fdbb0b";
export const ARTICLE_ID = "f00dc63a-6b47-42c3-8a93-af69eb28a1c0";

/**
 * Dedicated articles for the two API suites that hard-reset QA runs
 * (`prepareCleanQaRun` → `resetQaRuns` deletes every quality_assessment run for
 * a (project, article) pair). They share the same project but MUST NOT share an
 * article, or running them in parallel lets one suite delete the other's
 * in-flight run mid-decision. One article per resetting suite = no collision.
 */
export const QA_CONSENSUS_ARTICLE_ID = "f00dc63a-6b47-42c3-8a93-af69eb28a1c1";
export const QA_BLIND_REVIEW_ARTICLE_ID = "f00dc63a-6b47-42c3-8a93-af69eb28a1c2";

/**
 * Dedicated article for the QA reopen UI flow. The reopen test finalizes a QA
 * run; sharing {@link ARTICLE_ID} with `qa-flow` let a prior finalize make
 * session-open resume an already-finalized (terminal) run, so the test's
 * advance→consensus seeding returned 400. Its own article keeps the resumed
 * run non-terminal regardless of sibling test order.
 */
export const QA_REOPEN_ARTICLE_ID = "f00dc63a-6b47-42c3-8a93-af69eb28a1c3";

/**
 * Dedicated article for the consensus-AI-trace flow (extraction Scenario A +
 * QA Scenario B share it via kind-scoped run resets — extraction runs and QA
 * runs never collide on the same article).
 */
export const TRACE_ARTICLE_ID = "f00dc63a-6b47-42c3-8a93-af69eb28a1c4";

/** Dedicated project for the template-import test — intentionally CHARMS-free. */
export const IMPORT_PROJECT_ID = "e2e00001-0000-4000-8000-000000000001";

/** Dedicated project for the portable import/export test — provisioned WITH
 * CHARMS (the export button lives in the config editor, which mounts only
 * with an active template) and separate from IMPORT_PROJECT_ID so the two
 * template specs never flip each other's active template. */
export const PORTABLE_PROJECT_ID = "e2e00001-0000-4000-8000-000000000002";

/** Dedicated project for the entry-identity UI spec (rename/re-key + section
 * description). Provisioned WITH CHARMS; separate from the shared project
 * because a description edit stamps the template's `config_draft_since` and
 * a created entry lives until teardown — state the shared project's siblings
 * assume clean. */
export const IDENTITY_PROJECT_ID = "e2e00001-0000-4000-8000-000000000003";
export const IDENTITY_ARTICLE_ID = "f00dc63a-6b47-42c3-8a93-af69eb28a1c5";

/** Dedicated project for the screening flow (`flows/screening.ui.e2e.ts`):
 * who decides, blind decisions and arbitration are project-wide state, so the
 * flow owns its project and `resetScreeningProject` wipes it before each run.
 * No template: screening needs none. */
export const SCREENING_PROJECT_ID = "e2e00001-0000-4000-8000-000000000004";
/** Array order is insertion order: Alpha is the oldest record, so it is the
 * suggested keeper of the exact-PMID pair it forms with its duplicate record. */
export const SCREENING_ARTICLES = [
  { id: "f00dc63a-6b47-42c3-8a93-af69eb28a1c6", title: "E2E Screening Alpha", pmid: "39999901" },
  { id: "f00dc63a-6b47-42c3-8a93-af69eb28a1c7", title: "E2E Screening Beta" },
  { id: "f00dc63a-6b47-42c3-8a93-af69eb28a1c9", title: "E2E Screening Gamma" },
  {
    id: "f00dc63a-6b47-42c3-8a93-af69eb28a1c8",
    title: "E2E Screening Alpha (duplicate record)",
    pmid: "39999901",
  },
  { id: "f00dc63a-6b47-42c3-8a93-af69eb28a1ca", title: "E2E Screening Delta" },
] as const;

/** Fixed global-catalogue ids (match backend/app/seed.py). */
export const CHARMS_GLOBAL_TEMPLATE_ID = "000c0000-0000-0000-0000-000000000001";
export const PROBAST_GLOBAL_TEMPLATE_ID = "00b00000-0000-0000-0000-000000000001";

/** Plausible study text so AI extraction has grounded input (LLM opt-in). */
export const FIXTURE_ARTICLE_BLOCKS = [
  "We developed a prognostic model to predict 30-day mortality in adults admitted with community-acquired pneumonia.",
  "A retrospective cohort of 1,240 patients from two tertiary hospitals was used for development; candidate predictors included age, sex, CRP, urea, and respiratory rate.",
  "The model was fitted with logistic regression; discrimination was assessed by the c-statistic and calibration by the calibration slope.",
];
