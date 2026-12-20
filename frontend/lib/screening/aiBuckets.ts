/**
 * Groups an AI suggestion's per-criterion verdicts into the six display buckets
 * (inclusion / exclusion x met / not met / unclear), in a fixed order with the
 * empty ones kept, so the panel always reads the same way.
 */
import type {ScreeningAiSuggestionRead} from '@/services/screeningService';

export type AiCriterion = ScreeningAiSuggestionRead['criteria'][number];

const KINDS = ['inclusion', 'exclusion'] as const;
const VERDICTS = ['met', 'not_met', 'unclear'] as const;

export interface AiBucket {
  kind: AiCriterion['kind'];
  verdict: AiCriterion['verdict'];
  criteria: AiCriterion[];
}

export function groupCriteria(criteria: readonly AiCriterion[]): AiBucket[] {
  return KINDS.flatMap((kind) =>
    VERDICTS.map((verdict) => ({
      kind,
      verdict,
      criteria: criteria.filter((c) => c.kind === kind && c.verdict === verdict).sort((a, b) => a.n - b.n),
    })),
  );
}
