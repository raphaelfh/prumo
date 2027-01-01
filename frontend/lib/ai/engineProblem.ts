/**
 * Why the AI cannot run for a person, and the one sentence for each reason. Every place that uses
 * the AI says it from here; `components/ai/EngineProblem` adds the way on.
 *
 * The server decides whether there is a key: `availability` of the engine read is its key ladder
 * (the person's, the project's, the deployment's), and a start it refuses carries a code.
 */
import {t} from '@/lib/copy';
import type {LlmEngineRead} from '@/services/llmEngineService';
import type {SuggestionsRead} from '@/services/suggestionService';

export type EngineProblemCode = NonNullable<SuggestionsRead['engine_problem']>;

const SENTENCE: Record<EngineProblemCode, () => string> = {
  MISSING_API_KEY: () => t('aiKey', 'missing'),
  ENGINE_RETIRED: () => t('protocolStart', 'draftEngineRetired'),
  OWN_ENGINE_RETIRED: () => t('protocolStart', 'draftOwnEngineRetired'),
  LLM_ENDPOINT_UNAVAILABLE: () => t('protocolStart', 'draftConnectionUnavailable'),
};

export const engineProblemSentence = (problem: EngineProblemCode): string => SENTENCE[problem]();

/** The problem a refused start names; the API has a word of its own for a retired engine. */
export function engineProblemOfCode(code: string | null | undefined): EngineProblemCode | null {
  if (code === 'LLM_ENGINE_RETIRED') return 'ENGINE_RETIRED';
  return code != null && Object.hasOwn(SENTENCE, code) ? (code as EngineProblemCode) : null;
}

/** Whether the person has a key for this company's models, their own or another they may use. */
export const hasKeyFor = (read: LlmEngineRead, provider: string): boolean => read.availability[provider] != null;

/**
 * What would stop the person's next run, in the order the server checks it; null when it can start.
 * `refused` is what a refused start said, for as long as the read does not know better.
 */
export function engineProblemOf(
  read: LlmEngineRead | undefined,
  refused: EngineProblemCode | null = null,
): EngineProblemCode | null {
  if (read === undefined) return refused;
  if (read.default.retired) return 'ENGINE_RETIRED';
  if (read.effective.retired) return 'OWN_ENGINE_RETIRED';
  // An own host brings its own key, or needs none.
  const hasKey = read.effective.connection_id != null || hasKeyFor(read, read.effective.provider);
  return hasKey ? refused : 'MISSING_API_KEY';
}
