/**
 * Seeds an AI pre-screen for the screening flow's project without a model: one cancelled run over
 * three assignments, with an `ok` suggestion, a `failed` row and one assignment left unprocessed.
 * The service role writes the two backend-only tables (RLS deny-all, no policy for any API role) as
 * it writes the rest of this project's fixtures; nothing here reaches the API's run routes, and the
 * CI stack has no Celery worker, so no test may wait on a completed run.
 *
 * Shapes are the ones the runner writes: `engine` is `LlmTarget.model_dump` (`deviation` is a bool),
 * `prompt` is `RunPrompt` (criteria numbered 1..N, inclusion first), an `ok` row carries its
 * `generation_snapshot` (the table's `shape` CHECK), and every row carries every key (a PostgREST
 * bulk insert rejects rows whose keys differ).
 */
import { SCREENING_PROJECT_ID } from "./fixture-ids";
import { adminInsert, adminSelect } from "./supabase-admin";

const ENGINE = {
  provider: "openai",
  model: "e2e-model",
  mode_requested: "fast",
  mode_executed: "fast",
  connection_id: null,
  deviation: false,
};

const PROMPT = {
  name: "screening_title_abstract",
  version: "e2e",
  protocol_revision: 1,
  review_question: "Does a model predict sepsis?",
  criteria: [
    { n: 1, kind: "inclusion", text: "Adults" },
    { n: 2, kind: "exclusion", text: "Wrong population" },
  ],
  system_prompt: "You propose; humans decide.",
};

const SNAPSHOT = {
  engine: { provider: "openai", model: "e2e-model", mode_requested: "fast", connection_id: null },
  prompt: { name: PROMPT.name, version: PROMPT.version },
  params: { temperature: 0, output_retries: 1, request_limit: 3, total_tokens_limit: 20000 },
  inputs_sha256: "0".repeat(64),
  usage: { prompt_tokens: 0, completion_tokens: 0, request_ids: [] },
};

export async function seedAiPrescreen(args: {
  ok: string;
  failed: string;
  unprocessed: string;
}): Promise<{ runId: string; suggestionId: string }> {
  const [project] = await adminSelect<{ created_by_id: string }>(
    "projects",
    `id=eq.${SCREENING_PROJECT_ID}&select=created_by_id`,
  );
  const [run] = await adminInsert<{ id: string }>("screening_ai_runs", [
    {
      project_id: SCREENING_PROJECT_ID,
      created_by: project.created_by_id,
      cancelled_at: new Date().toISOString(),
      engine: ENGINE,
      prompt: PROMPT,
      assignment_ids: [args.ok, args.failed, args.unprocessed],
    },
  ]);
  const empty = {
    suggestion: null,
    criteria: null,
    confidence: null,
    reason: null,
    error_code: null,
    input_text: null,
    request_id: null,
    generation_snapshot: null,
  };
  const [ok] = await adminInsert<{ id: string }>("screening_ai_suggestions", [
    {
      ...empty,
      run_id: run.id,
      assignment_id: args.ok,
      outcome: "ok",
      suggestion: "include",
      criteria: [
        { n: 1, verdict: "met", quote: "gradient-boosted model", quote_verified: true },
        { n: 2, verdict: "not_met", quote: null, quote_verified: false },
      ],
      confidence: 0.9,
      reason: "Adults with sepsis.",
      input_text: "E2E Screening Alpha\n\nA seeded abstract.",
      request_id: "e2e-1",
      generation_snapshot: SNAPSHOT,
    },
    {
      ...empty,
      run_id: run.id,
      assignment_id: args.failed,
      outcome: "failed",
      error_code: "LLM_ERROR",
      input_text: "E2E Screening Beta\n\nA seeded abstract.",
    },
  ]);
  return { runId: run.id, suggestionId: ok.id };
}
