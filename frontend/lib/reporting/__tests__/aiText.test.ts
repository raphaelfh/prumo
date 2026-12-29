import {describe, expect, it} from 'vitest';

import {screeningAi} from '@/lib/copy/screeningAi';
import {aiUseText, screeningAiSentences} from '@/lib/reporting/aiText';
import {buildMethodsText, type MethodsFacts} from '@/lib/reporting/methodsText';

type ScreeningAi = NonNullable<MethodsFacts['screening_ai']>;
type Phase = NonNullable<ScreeningAi['title_abstract']>;

const NOTHING: Phase = {
  models: ['Claude Haiku 4.5'],
  prompt_versions: ['ab12'],
  first_read_at: '2026-12-01T10:00:00Z',
  last_read_at: '2026-12-01T12:00:00Z',
  read: 0,
  not_scored: {no_abstract: 0, failed: 0},
  outdated: 0,
  answers: {before: 0, after: 0, changed_after: 0},
  rulings_after: 0,
  second_look: null,
  full_text_answers_after: 0,
  line: {value: null, by_hand: false, kept: 0, kept_above: null, moves: []},
  agreement: null,
};
const OPENING =
  'At title and abstract, AI (Claude Haiku 4.5; prompt version ab12) compared records with the criteria, on Dec 1, 2026 (UTC).';

const facts = (screening_ai?: ScreeningAi | null) =>
  ({screening_ai, search_term_suggestions: [], term_suggestions: null}) as unknown as MethodsFacts;
const phase = (over: Partial<Phase>) => screeningAiSentences(facts({title_abstract: {...NOTHING, ...over}, earlier_runs: []}));

describe('what Methods says of the AI in screening', () => {
  it('says nothing about AI when screening_ai is missing', () => {
    expect(screeningAiSentences(facts())).toEqual([]);
    expect(screeningAiSentences(facts(null))).toEqual([]);
    expect(aiUseText(facts())).toBeNull();
  });

  it('says nothing of a phase in which the AI read no record', () => {
    expect(phase({first_read_at: null, last_read_at: null, models: [], prompt_versions: []})).toEqual([]);
  });

  it('leaves out a sentence with zero', () => {
    expect(phase({})).toEqual([OPENING]);
  });

  it('says every figure, in plain numbers', () => {
    const said = phase({
      last_read_at: '2026-12-05T12:00:00Z',
      models: ['Claude Haiku 4.5', 'GPT-5 mini'],
      read: 1648,
      not_scored: {no_abstract: 16, failed: 1},
      outdated: 2,
      answers: {before: 1500, after: 40, changed_after: 1},
      rulings_after: 3,
      second_look: {kept: 9, changed: 2, waiting: 0},
      full_text_answers_after: 12,
      line: {
        value: 40,
        by_hand: true,
        kept: 58,
        kept_above: 56,
        moves: [
          {at: '2026-12-03T10:00:00Z', value: 40},
          {at: '2026-12-04T10:00:00Z', value: null},
        ],
      },
      agreement: {fitted: 1400, not_fitted: 90, lost_finding: 10},
    });
    expect(said).toEqual([
      'At title and abstract, AI (Claude Haiku 4.5, GPT-5 mini; prompt version ab12) compared records with the criteria, from Dec 1, 2026 to Dec 5, 2026 (UTC).',
      '1,648 records have a reading with the present criteria and text.',
      '2 records were read only before the protocol, the AI or their text changed.',
      '16 records were not scored, as they had no abstract.',
      '1 record was not scored, as the AI gave no usable answer.',
      'On decided records, 1,500 answers came before the person saw the AI result.',
      'On decided records, 40 answers came after the person saw the AI result.',
      '1 of them changed an earlier answer.',
      '3 records were settled by somebody who had seen the AI result.',
      'The AI found nothing against 11 records that had been excluded: 9 stayed excluded after a second look, 2 changed after a second look.',
      'Of 1,490 records decided before anybody saw the AI result, its findings fitted the decision in 1,400 and did not fit in 90.',
      '10 records were left out of this comparison, as a quote of the AI was not in the text.',
      'At full text, 12 answers came from a person who had seen the AI result of that record at title and abstract.',
      'The line between more and less relevant records is at 40, set by hand.',
      '56 of 58 kept records are above it.',
      'It excluded no record.',
      'The line was moved by hand: to 40 on Dec 3, 2026; back to the suggested one on Dec 4, 2026 (UTC).',
    ]);
    expect(said.join(' ')).not.toMatch(/%|percent/);
  });

  it('says nothing of figures the server holds back', () => {
    expect(phase({read: 5, second_look: null, agreement: null}).join(' ')).not.toMatch(/second look|fitted|comparison/);
  });

  describe('one person, AI first', () => {
    const NONE = {findings_shown: 0, placed: 0, neither: 0, followed: 0, not_followed: 0};
    const SAID = {
      findings_shown: 'With one person, AI first, 3 answers came after the person saw what the AI found in the record.',
      placed: 'With one person, AI first, 3 answers came from the list in order of AI match, before the person saw what the AI found in the record.',
      neither: 'With one person, AI first, 3 answers came without any AI result of the record.',
      followed: '3 answers agreed with the suggestion of the AI, a Maybe counted as Include.',
      not_followed: '3 answers went against the suggestion of the AI, a Maybe counted as Include.',
    };

    it.each(Object.keys(SAID) as (keyof typeof SAID)[])('each AI-first sentence appears only when its count is above zero: %s', (key) => {
      expect(phase({ai_first: {...NONE, [key]: 3}})).toEqual([OPENING, SAID[key]]);
    });

    it('says nothing while nobody chose it, of zeros, or of what the server holds back', () => {
      expect(phase({ai_first: null})).toEqual([OPENING]);
      expect(phase({ai_first: NONE})).toEqual([OPENING]);
      expect(phase({ai_first: {...NONE, findings_shown: 3, followed: null, not_followed: null}})).toEqual([
        OPENING,
        SAID.findings_shown,
      ]);
    });

    it('says one answer as one', () => {
      expect(phase({ai_first: {...NONE, followed: 1}})[1]).toBe(
        '1 answer agreed with the suggestion of the AI, a Maybe counted as Include.',
      );
    });
  });

  it('names an earlier pre-screen once per run', () => {
    const said = screeningAiSentences(
      facts({title_abstract: null, earlier_runs: [{ran_at: '2026-11-03T10:00:00Z', model: 'Claude Haiku 4.5', records: 40}]}),
    );
    expect(said).toEqual(['An earlier AI pre-screen read 40 records on Nov 3, 2026 (Claude Haiku 4.5).']);
  });

  it('joins the AI use line of Methods, after the search terms', () => {
    const all = {
      ...facts({title_abstract: NOTHING, earlier_runs: []}),
      search_term_suggestions: [{model: 'Claude Haiku 4.5', offered: 5, accepted: 2}],
      sources: [],
      counts: {duplicates_removed: 0, identified_total: 0, screened: 0, externally_selected: 0},
      eligibility_changes_after_screening: null,
      reports_not_retrieved: 0,
      external_groups: [],
      dedup_bases: [],
    } as unknown as MethodsFacts;
    expect(buildMethodsText(all, null).split('\n').at(-1)).toBe(
      `AI use: For the search, AI offered terms (Claude Haiku 4.5): 2 of 5 were accepted. ${OPENING}`,
    );
  });

  it('says no percent, confidence or accuracy in any key', () => {
    for (const [key, text] of Object.entries(screeningAi)) {
      // The place among the records read is the one thing with a sign, and it is not the match.
      const said = key === 'place' ? text.replace('Higher than {{percent}}% of the', '') : text;
      expect(said, key).not.toMatch(/%|percent|confiden|accura/i);
    }
  });
});
