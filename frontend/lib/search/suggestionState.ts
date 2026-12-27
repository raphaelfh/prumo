/** What waits for the person in the suggested terms of a concept: its header says it while the concept is closed. */
import type {Suggestions} from '@/hooks/search/useSuggestions';
import {hasTerm, type BlocksStrategy} from '@/lib/search/strategyDocument';
import type {SuggestionRun} from '@/services/suggestionService';

type Concept = BlocksStrategy['concepts'][number];

/** Neither decided nor in the concept already. */
export function waitingCandidates(suggestions: Suggestions, concept: Concept): SuggestionRun['candidates'] {
  const run = suggestions.runOf(concept.id);
  return run?.candidates.filter(({index, term}) => !suggestions.decided(run, index) && !hasTerm(concept, term)) ?? [];
}

/** A number is how many wait, 1 or more; `null` when there is nothing to say. */
export type SuggestionState = 'working' | 'problem' | 'nothing' | number | null;

export function suggestionState(suggestions: Suggestions, concept: Concept): SuggestionState {
  // Without a state nothing was read: a viewer asks nothing.
  if (!suggestions.available || !suggestions.state) return null;
  const run = suggestions.runOf(concept.id);
  if (
    suggestions.lostSight(concept.id) ||
    suggestions.refusal?.conceptId === concept.id ||
    run?.status === 'failed' ||
    suggestions.unrecorded(concept.id)
  )
    return 'problem';
  if (suggestions.starting === concept.id || run?.status === 'running') return 'working';
  return waitingCandidates(suggestions, concept).length || (run?.status === 'nothing' ? 'nothing' : null);
}
