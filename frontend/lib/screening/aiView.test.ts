import {describe, expect, it} from 'vitest';

import {aiStep, offerLines, resultState, stateLine, tokensText, unfitText, verdictWord} from '@/lib/screening/aiView';
import type {ScreeningAiOffer, ScreeningAiOfferRead, ScreeningAiProgressRead} from '@/services/screeningAiService';

const OFFER: ScreeningAiOffer = {
  model: 'Claude Haiku 4.5',
  key_owner: 'user',
  price_level: '$$',
  records: 1648,
  no_abstract: 16,
  record_limit: 2472,
  tokens_in: 3_000_000,
  tokens_out: 1_000_000,
  identity: 'i1',
};
const READ: ScreeningAiOfferRead = {offer: OFFER, outdated: 0, not_read: 0};
const progress = (over: Partial<ScreeningAiProgressRead> = {}): ScreeningAiProgressRead => ({
  state: 'done',
  why: null,
  model: 'Claude Haiku 4.5',
  total: 1664,
  read: 1648,
  no_abstract: 16,
  failed: 0,
  last_read_at: null,
  line: null,
  ...over,
});

describe('resultState', () => {
  it.each([
    [{state: 'hidden'}, null],
    [{state: 'shown'}, null],
    [{state: 'not_read'}, 'The AI has not read this record.'],
    [{state: 'not_scored', why_not_scored: 'no_abstract'}, 'Not scored: no abstract'],
    [{state: 'not_scored', why_not_scored: 'failed'}, 'Not scored: the AI gave no usable answer'],
    [{state: 'outdated', outdated_by: 'criteria'}, 'Read before the protocol or the AI changed'],
    [{state: 'outdated', outdated_by: 'text'}, 'Read with an earlier text'],
  ] as const)('says each state in one sentence: %o', (result, said) => {
    expect(resultState(result)).toBe(said);
  });
});

describe('unfitText', () => {
  it.each([
    [null, null],
    [{kind: 'nothing_against', criteria: []}, 'The AI found no reason to exclude.'],
    [{kind: 'nothing_against', criteria: ['Randomised trial']}, 'The AI found no reason to exclude. Randomised trial: unclear.'],
    [{kind: 'against', criteria: ['Randomised trial']}, 'The AI found a criterion that speaks against it: Randomised trial.'],
    [{kind: 'against', criteria: ['Adults', 'In {{criteria}}']}, 'The AI found criteria that speak against it: Adults; In {{criteria}}.'],
  ] as const)('%o', (unfit, said) => {
    expect(unfitText(unfit && {kind: unfit.kind, criteria: [...unfit.criteria]})).toBe(said);
  });
});

it('names the verdicts', () => {
  expect((['met', 'not_met', 'unclear', 'not_mentioned'] as const).map(verdictWord)).toEqual([
    'Met', 'Not met', 'Unclear', 'Not mentioned',
  ]);
});

describe('offerLines', () => {
  it('says records, model, key, price level and limit', () => {
    expect(offerLines(OFFER)).toEqual([
      'The AI will read 1,648 records with Claude Haiku 4.5, on your key. Price level of this model: $$.',
      '16 records have no abstract and are not read.',
      'It may read up to 2,472 records in all, new imports included.',
    ]);
  });

  it('leaves out what is not known or not there', () => {
    expect(offerLines({...OFFER, key_owner: 'project', price_level: null, no_abstract: 0, records: 1})[0]).toBe(
      "The AI will read 1 record with Claude Haiku 4.5, on the project's key.",
    );
    expect(offerLines({...OFFER, no_abstract: 0})).toHaveLength(2);
    expect(offerLines({...OFFER, records: 0})[0]).toMatch(/^The AI will read new records with/);
  });

  it.each([
    [3_000_000, '3 million'],
    [1_240_000, '1.2 million'],
    [996_000, '1 million'],
    [123_456, '120,000'],
    [640, '640'],
    [0, '0'],
  ])('%d tokens are about %s', (n, said) => {
    expect(tokensText(n)).toBe(said);
  });
});

describe('aiStep', () => {
  it('is at most one', () => {
    expect(aiStep(progress({state: 'off'}), READ)).toBeNull();
    expect(aiStep(progress({state: 'reading'}), {...READ, not_read: 3})).toBeNull();
    expect(aiStep(progress({state: 'stopped', why: 'no_progress'}), {...READ, not_read: 3})).toEqual({kind: 'continue'});
    expect(aiStep(progress(), {...READ, not_read: 3})).toEqual({kind: 'read', notRead: 3});
    expect(aiStep(progress(), READ)).toBeNull();
    expect(aiStep(progress(), undefined)).toBeNull();
  });

  it.each(['criteria_changed', 'limit_met', 'key_lost', 'not_manager', null] as const)(
    'stopped by %s asks for a new consent, where something is left',
    (why) => {
      expect(aiStep(progress({state: 'stopped', why}), READ)).toEqual({kind: 'consent', offer: OFFER});
      expect(aiStep(progress({state: 'stopped', why}), {...READ, offer: {...OFFER, records: 0}})).toBeNull();
    },
  );
});

describe('stateLine', () => {
  it.each([
    ['no_progress', 'The AI has stopped reading: nothing new for 10 minutes.'],
    ['limit_met', 'The AI has stopped reading: it read as many records as you agreed to.'],
    ['key_lost', 'The AI has stopped reading: the key or the model no longer works.'],
    ['not_manager', 'The AI has stopped reading: who let it read no longer manages the project.'],
    [null, 'The AI has stopped reading.'],
  ] as const)('%s', (why, said) => {
    expect(stateLine(progress({state: 'stopped', why}), READ)).toBe(said);
  });

  it('says that what the AI is asked changed, as the question or the designs may have, with how many were read before', () => {
    const stopped = progress({state: 'stopped', why: 'criteria_changed'});
    expect(stateLine(stopped, {...READ, outdated: 1648})).toBe(
      'What the AI is asked has changed. 1,648 records were read before.',
    );
    expect(stateLine(stopped, READ)).toBe('What the AI is asked has changed.');
    expect(stateLine(stopped, undefined)).toBe('What the AI is asked has changed.');
  });

  it('is empty while nothing stopped', () => {
    expect(stateLine(progress(), READ)).toBeNull();
    expect(stateLine(progress({state: 'reading'}), READ)).toBeNull();
  });
});
