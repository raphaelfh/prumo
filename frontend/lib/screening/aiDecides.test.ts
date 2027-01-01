import {describe, expect, it} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {acceptanceLines, acceptedLines, decidingLine, earlierLines, isDeciding, takeBackLines} from '@/lib/screening/aiDecides';
import {checkErrorMessage} from '@/lib/screening/aiOnly';
import type {ScreeningAiAcceptance, ScreeningAiCheckRead} from '@/services/screeningAiService';
import {decisionsRead} from '@/test/helpers/screeningAi';

const acceptance = (over: Partial<ScreeningAiAcceptance> = {}): ScreeningAiAcceptance => ({
  can_accept: true, why_not: null, exclude: 1204, include: 131, person: 142, not_covered: 0, stop_waiting: 0, affected: 0, ...over,
});

describe('what letting the AI decide would do', () => {
  it('names what nobody will read before anything else, then what stays with people', () => {
    expect(acceptanceLines(acceptance(), 'one_person')).toEqual([
      'The AI will exclude 1,204 articles, and nobody will read them. It will keep 131 articles for full text and leave 142 articles to you.',
    ]);
  });

  it('adds only what is so', () => {
    expect(acceptanceLines(acceptance({exclude: 1, not_covered: 240, stop_waiting: 3, affected: 2}), 'two_people')).toEqual([
      'The AI will exclude 1 article, and nobody will read it. It will keep 131 articles for full text and leave 142 articles to you.',
      '240 articles were not in the check: you answer them.',
      'From then on one answer is enough for each article. 3 articles have one already: it counts, not the AI.',
      '2 articles with extraction or quality data may enter or leave the included list. Their data stays.',
    ]);
    expect(acceptanceLines(acceptance({exclude: 0}), 'one_person')[0]).toBe(
      'The AI will exclude no article. It will keep 131 articles for full text and leave 142 articles to you.',
    );
  });
});

it('an earlier check says what it found, or why it has no result, without the one on the page', () => {
  const of = {started_at: '2026-12-01T10:00:00Z', ended_at: '2026-12-03T10:00:00Z', drawn: 900, answered: 187, kept: 10};
  const check = {
    check_id: 'c3',
    earlier: [
      {...of, check_id: 'c3', number: 3, ended_how: 'finished', dropped: 0, shown_percent: 26},
      {...of, check_id: 'c2', number: 2, ended_how: 'given_up', kept: 4, dropped: null, shown_percent: null},
      {...of, check_id: 'c1', number: 1, ended_how: 'finished', dropped: 1, shown_percent: 40},
    ],
  } as unknown as ScreeningAiCheckRead;
  expect(earlierLines(check)).toEqual([
    'Check 2, Dec 3, 2026: no result, 4 of 187 kept.',
    'Check 1, Dec 3, 2026: You kept 10 of 187. The AI would have dropped 1 of them. With 95% confidence, it could drop up to 40% of the articles you would keep.',
  ]);
});

it('who let it decide, and that it stopped', () => {
  const at = '2026-12-28T10:00:00Z';
  expect(acceptedLines({by: 'Ana Silva', at, stopped_at: null})).toEqual(['Ana Silva let the AI decide on Dec 28, 2026.']);
  expect(acceptedLines({by: null, at, stopped_at: '2026-12-29T10:00:00Z'})).toEqual([
    'A manager let the AI decide on Dec 28, 2026.',
    'It stopped on Dec 29, 2026.',
  ]);
});

describe('how far the AI is', () => {
  it.each([
    ['at work', {to_go: 1077}, false, 'The AI is deciding. 1,077 articles to go.', false],
    ['stalled', {to_go: 1, stalled: true}, false, 'The AI stopped before it was done. 1 article to go.', true],
    ['asked something else', {to_go: 9, paused: true}, false, 'The criteria or the AI model changed, so the AI stopped. 9 articles to go. Put the earlier ones back to go on.', false],
    ['during a later check', {to_go: 9, paused: true}, true, 'The AI waits until the random check ends. 9 articles to go.', false],
    ['done', {}, false, 'The AI excluded 1,204 articles that nobody has read, kept 131 articles for full text and left 142 articles to you.', false],
  ])('%s', (_name, over, checking, text, canContinue) => {
    expect(decidingLine(decisionsRead(over), checking)).toEqual({text, canContinue});
  });
});

describe('taking it back', () => {
  const back = {returned: 1310, answered: 22, read_at_full_text: 3};
  it('says its three numbers, and what ends', () => {
    expect(takeBackLines(back, true)).toBe(
      '1,310 articles return to you. 22 articles have a person’s answer, which stays. 3 articles keep the AI’s decision, because their full text has an answer. The AI stops deciding, and one person decides. These articles cannot be checked again with the same criteria and model.'.replaceAll('’', "'"),
    );
  });
  it('leaves out what is not so', () => {
    expect(takeBackLines({returned: 1, answered: 0, read_at_full_text: 0}, false)).toBe(
      '1 article returns to you. These articles cannot be checked again with the same criteria and model.',
    );
  });
});

it('a refused acceptance has its own sentence', () => {
  const refused = (code: string, why?: string) => checkErrorMessage(new ApiError(code, code, 409, undefined, why ? {why} : undefined));
  expect(refused('SCREENING_AI_CHECK_CHANGED')).toBe('The figures changed. Look at the new ones and try again.');
  expect(refused('SCREENING_AI_CHECK_NOT_READY', 'criteria_changed')).toMatch(/^The criteria or the AI model changed since this check\./);
  expect(refused('SCREENING_AI_CHECK_NOT_READY', 'stopped')).toBe('The AI no longer decides by this check.');
});

it('is at work only with records left, and neither paused nor stalled: else the page does not ask again', () => {
  expect(isDeciding(decisionsRead({to_go: 3}))).toBe(true);
  for (const over of [{to_go: 0}, {to_go: 3, paused: true}, {to_go: 3, stalled: true}]) {
    expect(isDeciding(decisionsRead(over))).toBe(false);
  }
});
