import {describe, expect, it} from 'vitest';

import type {Suggestions} from '@/hooks/search/useSuggestions';
import type {BlocksStrategy, Term} from '@/lib/search/strategyDocument';
import {suggestionState, waitingCandidates} from '@/lib/search/suggestionState';
import {suggestionRun, word} from '@/test/helpers/searchHarness';

const concept = (...terms: Term[]): BlocksStrategy['concepts'][number] => ({id: 'c1', name: 'People', element: null, terms});

type Run = ReturnType<typeof suggestionRun>;

/** What `useSuggestions` answers with this run for `c1`, unless `over` says otherwise. */
const withRun = (run?: Partial<Run>, over: Partial<Suggestions> = {}): Suggestions => {
  const made = run && suggestionRun(run);
  return {
    state: {model: 'Model A', engine: 'engine-a', engine_problem: null, sends_question: false, runs: made ? [made] : []},
    available: true,
    loadError: null,
    reload: () => {},
    runOf: (id) => (id === 'c1' ? made : undefined),
    lostSight: () => false,
    start: () => false,
    starting: null,
    refusal: null,
    decide: () => {},
    decided: (one, index) => one.candidates[index].decision !== null,
    unrecorded: () => false,
    recordAgain: () => {},
    ...over,
  };
};

const refusalOf = (conceptId: string) => ({refusal: {conceptId, message: 'Not started.'}});
const decidedFirst = suggestionRun().candidates.map((one, i) => ({...one, decision: i === 0 ? ('dismissed' as const) : null}));

describe('suggestionState', () => {
  it.each<[string, Suggestions, ReturnType<typeof suggestionState>]>([
    ['nothing was ever asked', withRun(), null],
    ['a run is under way', withRun({status: 'running', candidates: []}), 'working'],
    ['a start is under way', withRun(undefined, {starting: 'c1'}), 'working'],
    ['the start of another concept is under way', withRun(undefined, {starting: 'c2'}), null],
    ['two wait', withRun({}), 2],
    ['one was decided', withRun({candidates: decidedFirst}), 1],
    ['the AI had no other term', withRun({status: 'nothing', candidates: []}), 'nothing'],
    ['a run ended with nothing left to decide', withRun({candidates: []}), null],
    ['the run failed', withRun({status: 'failed', error_code: 'TIMEOUT', candidates: []}), 'problem'],
    ['an open run is out of sight', withRun({status: 'running', candidates: []}, {lostSight: () => true}), 'problem'],
    ['a start was refused', withRun(undefined, refusalOf('c1')), 'problem'],
    ['a start of another concept was refused', withRun(undefined, refusalOf('c2')), null],
    ['a choice was not recorded', withRun({candidates: []}, {unrecorded: (id) => id === 'c1'}), 'problem'],
    ['a problem wins over those that wait', withRun({}, {unrecorded: () => true}), 'problem'],
    ['the server has no suggestions', withRun({}, {available: false}), null],
    ['nothing is read, as for a viewer', withRun({}, {state: undefined}), null],
  ])('%s', (_, suggestions, expected) => {
    expect(suggestionState(suggestions, concept())).toBe(expected);
  });

  it('a candidate that the concept already has does not wait', () => {
    expect(suggestionState(withRun({}), concept(word('Wheeze')))).toBe(1);
    expect(waitingCandidates(withRun({}), concept(word('Wheeze'))).map(({index}) => index)).toEqual([1]);
    expect(suggestionState(withRun({}), concept(word('wheeze'), word('bronchial spasm')))).toBeNull();
  });
});
