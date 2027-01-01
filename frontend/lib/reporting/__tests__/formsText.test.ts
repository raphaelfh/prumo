import {describe, expect, it} from 'vitest';

import {aiUseText} from '@/lib/reporting/aiText';
import {formLines} from '@/lib/reporting/formsText';
import type {MethodsFacts} from '@/lib/reporting/methodsText';

type Forms = NonNullable<MethodsFacts['forms']>;
type Form = Forms['forms'][number];

const FORM: Form = {
  kind: 'extraction',
  name: 'CHARMS',
  versions: [2],
  published: 5,
  by_one: 1,
  by_two: 4,
  questions_by_two: 120,
  differed: 8,
  settled_by_answerer: 5,
  settled_by_other: 3,
  ai_reports: 0,
  ai_models: [],
};
const TOOL: Form = {...FORM, kind: 'quality_assessment', name: 'PROBAST', versions: [1, 3]};
const SEEN = "[To complete: whether these people worked without seeing each other's answers.]";

const facts = (forms: Forms | null | undefined, selected_outside = 0) =>
  ({forms, counts: {selected_outside}, search_term_suggestions: [], term_suggestions: null}) as unknown as MethodsFacts;
const lines = (...forms: Form[]) => formLines(facts({in_review: 6, forms}));
/** The line of one extraction form; the other line says what quality still needs. */
const line = (over: Partial<Form>) => lines({...FORM, ...over})[0];

describe('what Methods says of extraction and quality', () => {
  it('names the form, its version, the reports, the people and how differences were settled', () => {
    expect(lines(FORM, TOOL)).toEqual([
      'Data extraction: 5 of 6 reports have published answers, with the form "CHARMS" (version 2). ' +
        'One person answered for 1 report and two or more people for 4. ' +
        'In the same report, two or more people answered 120 questions; 8 had different answers. ' +
        'Of these, 5 were settled by a person who had answered and 3 by another team member. ' +
        SEEN,
      'Quality assessment: 5 of 6 reports have published answers, with the tool "PROBAST" (versions 1 and 3). ' +
        'One person answered for 1 report and two or more people for 4. ' +
        'In the same report, two or more people answered 120 questions; 8 had different answers. ' +
        'Of these, 5 were settled by a person who had answered and 3 by another team member. ' +
        SEEN,
    ]);
  });

  it('asks nothing of a second person where there was none', () => {
    const one = {by_one: 5, by_two: 0, questions_by_two: 0, differed: 0, settled_by_answerer: 0, settled_by_other: 0};
    expect(line(one)).toBe(
      'Data extraction: 5 of 6 reports have published answers, with the form "CHARMS" (version 2). One person answered for 5 reports.',
    );
  });

  it('says in how many published assessments a required question has no answer', () => {
    const tool = (incomplete: number) => lines(FORM, {...TOOL, incomplete})[1];
    expect(tool(2)).toContain('(versions 1 and 3). In 2 of them, required questions have no answer. One person');
    expect(tool(1)).toContain('In 1 of them, required questions have no answer.');
    expect(tool(0)).not.toContain('required questions');
  });

  it('says when nobody differed', () => {
    const none = {by_one: 0, by_two: 5, differed: 0, settled_by_answerer: 0, settled_by_other: 0};
    expect(line(none)).toContain(
      'Two or more people answered for 5 reports. In the same report, two or more people answered 120 questions; none had different answers. [To',
    );
  });

  it.each([
    [{differed: 3, settled_by_answerer: 3, settled_by_other: 0}, 'All were settled by a person who had answered.'],
    [{differed: 3, settled_by_answerer: 0, settled_by_other: 3}, 'All were settled by another team member.'],
    [{differed: 1, settled_by_answerer: 0, settled_by_other: 1}, '1 had different answers. It was settled by another team member.'],
    [{differed: 3, settled_by_answerer: 1, settled_by_other: 1}, '[To complete: how the differences were settled.]'],
  ])('says who settled them %o', (over, said) => {
    expect(line(over)).toContain(said);
  });

  it('leaves a gap for reports in which nobody\'s own answer is stored', () => {
    expect(line({by_one: 0, by_two: 4})).toContain(
      'Two or more people answered for 4 reports. [To complete: who gave the answers for 1 report.]',
    );
  });

  it('leaves a gap for what has no published report, once the review has reports', () => {
    expect(lines()).toEqual([
      '[To complete: how data were extracted. No report has published answers in prumo yet.]',
      '[To complete: how the quality of the reports was assessed. No report has published answers in prumo yet.]',
    ]);
    expect(formLines(facts({in_review: 0, forms: []}))).toEqual([]);
  });

  it('says how the total is made up once reports were selected outside prumo', () => {
    const [split] = formLines(facts({in_review: 7, forms: [FORM]}, 2));
    expect(split).toBe('Reports in the review: 7, of which 5 by screening and 2 selected outside prumo.');
    expect(lines(FORM).join('\n')).not.toContain('selected outside prumo');
  });

  it.each([[null], [undefined]])('says nothing for an older server that sends %s', (forms) => {
    expect(formLines(facts(forms))).toEqual([]);
    expect(aiUseText(facts(forms))).toBeNull();
  });
});

describe('what the AI statement says of them', () => {
  const ai = (...forms: Form[]) => aiUseText(facts({in_review: 6, forms}));

  it('names the models and the reports, and who decided', () => {
    expect(ai({...FORM, ai_reports: 4, ai_models: ['gpt-5', 'claude']}, {...TOOL, ai_reports: 1, ai_models: []})).toBe(
      'For data extraction, AI (gpt-5, claude) suggested answers in 4 reports; a person gave or accepted each published answer. ' +
        'For quality assessment, AI (model not recorded) suggested answers in 1 report; a person gave or accepted each published answer.',
    );
  });

  it('says nothing where it suggested nothing', () => {
    expect(ai(FORM, TOOL)).toBeNull();
  });
});
