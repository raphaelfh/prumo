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
  ({screening_ai, search_term_suggestions: [], term_suggestions: null, forms: {in_review: 0, forms: []}}) as unknown as MethodsFacts;
const phase = (over: Partial<Phase>) => screeningAiSentences(facts({title_abstract: {...NOTHING, ...over}, earlier_runs: [], checks: []}));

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
      'The AI found nothing against 11 records that had been excluded: 9 stayed excluded when checked again, 2 changed when checked again.',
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
    expect(phase({read: 5, second_look: null, agreement: null}).join(' ')).not.toMatch(/checked again|fitted|comparison/);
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
      facts({title_abstract: null, earlier_runs: [{ran_at: '2026-11-03T10:00:00Z', model: 'Claude Haiku 4.5', records: 40}], checks: []}),
    );
    expect(said).toEqual(['An earlier AI pre-screen read 40 records on Nov 3, 2026 (Claude Haiku 4.5).']);
  });

  describe('random checks', () => {
    const CHECK = {
      number: 1,
      started_at: '2026-12-26T10:00:00Z',
      ended_at: '2026-12-28T10:00:00Z',
      ended_how: 'finished' as const,
      people: 1 as const,
      model: 'Claude Haiku 4.5',
      prompt_version: 'ab12',
      drawn: 1664,
      answered: 187,
      kept: 10,
      left_the_review: 0,
      dropped: 1,
      shown_percent: 40,
      placed_before: 0,
      seen_before: 0,
      changed_later: 0,
      accepted_by: null,
      accepted_at: null,
      stopped_at: null,
    };
    const NO_RESULT = {dropped: null, shown_percent: null, placed_before: null, seen_before: null, changed_later: null};
    const said = (...checks: NonNullable<ScreeningAi['checks']>) =>
      screeningAiSentences(facts({title_abstract: null, earlier_runs: [], checks}));
    const FIRST =
      'Random check 1 (Claude Haiku 4.5; prompt version ab12), from Dec 26, 2026 to Dec 28, 2026 (UTC): one person answered records in an order drawn at random from 1,664, with the AI hidden.';

    it('says what a finished one found', () => {
      expect(said(CHECK)).toEqual([
        FIRST,
        'Of 187 answered records, 10 were kept, and the AI would have dropped 1 of these.',
        'With 95% confidence, it could drop up to 40% of the records people would keep.',
      ]);
    });

    it('says what may have swayed it, and what was changed since', () => {
      expect(said({...CHECK, placed_before: 3, seen_before: 1, left_the_review: 2, changed_later: 2}).slice(3)).toEqual([
        '3 answers were on records that the AI match had placed before.',
        '1 answer came after an AI result was seen.',
        '2 records left the review.',
        '2 of these answers were changed later.',
      ]);
    });

    it('names one that was given up, and one that kept too few, with no figure of the AI', () => {
      const ended = {...CHECK, ...NO_RESULT, answered: 12, kept: 3};
      expect(said({...ended, ended_how: 'given_up'}, {...ended, number: 2, ended_how: 'too_few'}).filter((_, at) => at % 2 === 1)).toEqual([
        'It was given up after 12 answered records, 3 of them kept, and has no result.',
        'All were answered and only 3 kept, so it has no result.',
      ]);
    });

    it('names who let the AI decide on the strength of it, when, and that it stopped', () => {
      const accepted = {...CHECK, accepted_by: 'Ana Silva', accepted_at: '2026-12-28T23:30:00Z'};
      expect(said(accepted).slice(3)).toEqual(['Ana Silva let the AI decide on Dec 28, 2026 (UTC).']);
      expect(said({...accepted, accepted_by: null, stopped_at: '2026-12-29T10:00:00Z'}).slice(3)).toEqual([
        'A manager let the AI decide on Dec 28, 2026 (UTC).',
        'It stopped on Dec 29, 2026 (UTC).',
      ]);
    });

    it('says of an open one only that it is there', () => {
      const open = {...CHECK, ...NO_RESULT, people: 2 as const, ended_at: null, ended_how: null, answered: null, kept: null, left_the_review: null};
      expect(said(open)).toEqual([
        FIRST.replace('from Dec 26, 2026 to Dec 28, 2026', 'on Dec 26, 2026').replace('one person', 'two people'),
        'It is not finished.',
      ]);
    });
  });

  describe('what the AI decided alone', () => {
    const DECISIONS = {
      excluded: 1204, kept: 131, left_to_people: {rule: 100, seen: 20, text: 1, duplicate: 15, work: 6},
      changed: 12, confirmed: 3, taken_back: 40, earlier_criteria: 7, not_covered: 240,
    };
    const NONE = {
      excluded: 0, kept: 0, left_to_people: {rule: 0, seen: 0, text: 0, duplicate: 0, work: 0},
      changed: 0, confirmed: 0, taken_back: 0, earlier_criteria: 0, not_covered: 0,
    };
    const said = (over: object | null) =>
      aiUseText({...facts(), ai_decisions: over && {...NONE, ...over}} as unknown as MethodsFacts);
    const NO_GUIDANCE =
      'When this function was built (December 2026), prumo found no guidance that accepts a general AI model as the only screener in a review presented as systematic.';

    it('says every figure, that nobody read what it excluded, and that no guidance accepts it', () => {
      expect(said(DECISIONS)).toBe(
        [
          'At title and abstract, the AI alone excluded 1,204 records.',
          'Nobody read the 1,204 records the AI excluded.',
          NO_GUIDANCE,
          'The AI alone kept 131 records for full text.',
          'It left 142 records to a person: 100 with more than half of the criteria unclear or no reading, 20 whose AI result somebody had seen before, 1 whose title or abstract changed after the check, 15 as possible duplicates, 6 with extraction or quality data.',
          'A person replaced 12 decisions of the AI with the opposite.',
          'A person confirmed 3 decisions of the AI.',
          '40 decisions of the AI were taken back.',
          '7 decisions of the AI that stand were made with earlier criteria, model or prompt.',
          'No accepted check covers 240 records that still wait.',
        ].join(' '),
      );
    });

    it('says one in the singular', () => {
      expect(said({excluded: 1, kept: 1, left_to_people: {...NONE.left_to_people, seen: 1}, changed: 1, confirmed: 1, taken_back: 1, earlier_criteria: 1, not_covered: 1})).toBe(
        [
          'At title and abstract, the AI alone excluded 1 record.',
          'Nobody read the 1 record the AI excluded.',
          NO_GUIDANCE,
          'The AI alone kept 1 record for full text.',
          'It left 1 record to a person: 1 whose AI result somebody had seen before.',
          'A person replaced 1 decision of the AI with the opposite.',
          'A person confirmed 1 decision of the AI.',
          '1 decision of the AI was taken back.',
          '1 decision of the AI that stands was made with earlier criteria, model or prompt.',
          'No accepted check covers 1 record that still waits.',
        ].join(' '),
      );
    });

    it('leaves out every sentence at zero, the fixed ones too', () => {
      expect(said({})).toBeNull();
      expect(said(null)).toBeNull();
      expect(said({kept: 2})).toBe('The AI alone kept 2 records for full text.');
    });
  });

  it('joins the AI use line of Methods, after the search terms', () => {
    const NO_PHASE = {decided_by_one: 0, decided_by_two: 0, waiting: 0, settled_by_pair: 0, settled_by_other: 0, settled_after_merge: 0, choice_changes: []};
    const all = {
      ...facts({title_abstract: NOTHING, earlier_runs: [], checks: []}),
      search_term_suggestions: [{model: 'Claude Haiku 4.5', offered: 5, accepted: 2}],
      sources: [],
      counts: {duplicates_removed: 0, identified_total: 0, screened: 0, selected_outside: 0},
      eligibility_changes_after_screening: null,
      reports_not_retrieved: 0,
      external_groups: [],
      dedup_bases: [],
      searches_without_records: [],
      title_abstract: NO_PHASE,
      full_text: NO_PHASE,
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
