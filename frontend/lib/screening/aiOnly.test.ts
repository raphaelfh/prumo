import {describe, expect, it} from 'vitest';

import {ApiError} from '@/integrations/api/client';
import {checkErrorMessage, checkLine, isOpen, progressText, resultLines, saidAfterAnswer, whyNotText} from '@/lib/screening/aiOnly';
import type {ScreeningAiCheckRead} from '@/services/screeningAiService';

const read = (over: Partial<ScreeningAiCheckRead> = {}): ScreeningAiCheckRead => ({
  state: 'open',
  check_id: 'c1',
  number: 1,
  ended_how: null,
  answered: 112,
  kept: 6,
  left_the_review: 0,
  waits_for_others: false,
  result: null,
  waiting_for_me: [],
  next: [],
  can_start: null,
  why_not: null,
  pool: null,
  earlier: [],
  ...over,
});
const result = {answered: 187, kept: 10, dropped: 1, shown_percent: 40, placed_before: 0, seen_before: 0, at: '2026-12-28T10:00:00Z'};

describe('how far a random check is', () => {
  it('counts what is kept and answered, and nothing else', () => {
    expect(progressText(read({answered: 1112}))).toBe('Random check: 6 of 10 kept, 1,112 answered.');
    expect(checkLine(read(), true)).toEqual({text: 'Random check: 6 of 10 kept, 112 answered.', step: null});
  });

  it('names the gap of the person, else only that some records wait', () => {
    expect(checkLine(read({waiting_for_me: ['a']}), false)).toEqual({
      text: 'Random check: 6 of 10 kept, 112 answered. The check waits for 1 article you have not answered.',
      step: 'gap',
    });
    expect(checkLine(read({waiting_for_me: ['a', 'b'], waits_for_others: true}), false).text).toMatch(
      /The check waits for 2 articles you have not answered\.$/,
    );
    expect(checkLine(read({waits_for_others: true}), false)).toEqual({
      text: 'Random check: 6 of 10 kept, 112 answered. Some articles before these still wait for an outcome.',
      step: null,
    });
  });

  it('at ten kept a manager can end it, and others read who can', () => {
    const ready = read({state: 'ready', kept: 10});
    expect(checkLine(ready, true)).toEqual({text: 'Random check: 10 kept.', step: 'result'});
    expect(checkLine(ready, false)).toEqual({text: 'Random check: 10 kept. A manager can see the result.', step: null});
  });

  it('with too few kept it can only be closed', () => {
    const none = read({state: 'ready', kept: 4});
    const text = 'Fewer than 10 articles were kept, so there is no result.';
    expect(checkLine(none, true)).toEqual({text, step: 'close'});
    expect(checkLine(none, false)).toEqual({text, step: null});
  });

  it('paused, a manager reads how to go on', () => {
    const paused = read({state: 'paused', waiting_for_me: ['a']});
    expect(checkLine(paused, true)).toEqual({
      text: 'The criteria or the AI model changed, so the random check is paused. Put the earlier ones back to go on, or give it up and start a new one.',
      step: null,
    });
    expect(checkLine(paused, false).text).toBe('The criteria or the AI model changed, so the random check is paused.');
  });

  it('after an answer it names the records skipped, for the count stands still until they are answered', () => {
    const skipped = read({waiting_for_me: ['a', 'b'], waits_for_others: true});
    expect(saidAfterAnswer(skipped, false)).toBe('6 of 10 kept, 2 skipped');
    expect(saidAfterAnswer({...skipped, state: 'paused'}, false)).toBe('The criteria or the AI model changed, so the random check is paused.');
  });

  it('is said after an answer, and at the tenth who can see the result', () => {
    expect(saidAfterAnswer(read(), false)).toBe('Random check: 6 of 10 kept');
    expect(saidAfterAnswer(read({state: 'ready', kept: 10}), false)).toBe('Random check: 10 kept. A manager can see the result.');
    expect(saidAfterAnswer(read({state: 'ready', kept: 10}), true)).toBe('Random check: 10 kept. You can see the result.');
  });

  it.each(['open', 'paused', 'ready'] as const)('%s is open', (state) => expect(isOpen(read({state}))).toBe(true));
  it.each(['none', 'result', 'closed'] as const)('%s is not', (state) => expect(isOpen(read({state}))).toBe(false));
});

describe('what a finished check found', () => {
  it.each([
    [0, 26, 'You kept 10 of 187. The AI would have dropped none of them. With 95% confidence, it could still drop up to 26% of the articles you would keep.'],
    [1, 40, 'You kept 10 of 187. The AI would have dropped 1 of them. With 95% confidence, it could drop up to 40% of the articles you would keep.'],
    [10, 100, 'You kept 10 of 187. The AI would have dropped all 10 of them. With 95% confidence, it could drop up to 100% of the articles you would keep.'],
  ])('with %i dropped', (dropped, shown_percent, text) => {
    const done = read({state: 'result', result: {...result, dropped, shown_percent}});
    expect(resultLines(done)[0]).toBe(text);
  });

  it('says of what day it is and what it cannot tell, whatever it found', () => {
    expect(resultLines(read({state: 'result', result}))).toEqual([
      expect.stringMatching(/^You kept 10 of 187/),
      'It holds for the criteria and AI model of Dec 28, 2026. It compares the AI with your answers, not with the truth.',
    ]);
  });

  it('names what may have swayed the answers, what left the review, and that it is not the first check', () => {
    const done = read({state: 'result', number: 3, left_the_review: 2, result: {...result, placed_before: 1, seen_before: 4}});
    expect(resultLines(done).slice(2)).toEqual([
      '1 answer was on an article that the AI match had placed before.',
      '4 answers came after an AI result was seen.',
      '2 articles left the review.',
      'This is check 3 of this review. Each new check makes it more likely that one looks good by chance.',
    ]);
  });
});

describe('a refusal', () => {
  const refused = (code: string, why?: string) => checkErrorMessage(new ApiError(code, code, 409, undefined, why ? {why} : undefined));

  it('has one sentence for each reason', () => {
    const whys = ['ai_off', 'no_full_text', 'no_criteria', 'deciding', 'not_read', 'too_few', 'paused', 'waiting', 'ended', 'no_result'];
    const said = [refused('SCREENING_AI_CHECK_OPEN'), ...whys.map((why) => refused('SCREENING_AI_CHECK_NOT_READY', why))];
    expect(new Set(said).size).toBe(11);
    said.forEach((text) => expect(text).toMatch(/^[A-Z].+\.$/));
    expect(refused('SCREENING_AI_CHECK_NOT_READY', 'newer')).toBe('The random check changed while this was open. It has been reloaded.');
  });

  it('is the same sentence before the start', () => {
    expect(whyNotText('no_full_text')).toBe(refused('SCREENING_AI_CHECK_NOT_READY', 'no_full_text'));
  });
});
