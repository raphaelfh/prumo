import { describe, expect, it } from 'vitest';

import { finishQuestion, startConsensusQuestion, type FinishGaps } from '@/lib/runs/runQuestions';

const q = (label: string, place = 'Study') => ({ label, place });
const gaps = (over: Partial<FinishGaps>): FinishGaps =>
  ({ unkept: [], unkeptCount: 0, required: [], empty: [], nothing: false, ...over });

describe('finishQuestion', () => {
  it('names what is left out, and where it is', () => {
    const asked = finishQuestion(gaps({ unkept: [q('Country'), q('Effect estimate', 'Model 1')], unkeptCount: 2, empty: [q('Funding')] }), true);
    expect(asked?.lines).toEqual([
      { text: '2 published answers are not in your revision:', names: ['Country (Study)', 'Effect estimate (Model 1)'] },
      { text: '1 other question has no answer:', names: ['Funding (Study)'] },
      'What you leave out is no longer part of the article when it is published.',
    ]);
  });

  it('names five at most, and counts the rest', () => {
    const empty = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((label) => q(label));
    expect(finishQuestion(gaps({ empty }), false)?.lines[0]).toMatchObject({
      names: ['a (Study)', 'b (Study)', 'c (Study)', 'd (Study)', 'e (Study)', 'and 2 more'],
    });
  });

  it('counts a published answer whose entry is gone', () => {
    expect(finishQuestion(gaps({ unkept: [q('Country')], unkeptCount: 2 }), true)?.lines[0])
      .toMatchObject({ names: ['Country (Study)', 'and 1 more'] });
  });

  it('says which required question must be answered, and nothing about leaving it out', () => {
    const country = [q('Country')];
    const asked = finishQuestion(gaps({ unkept: country, unkeptCount: 1, required: country }), true);
    expect(asked?.lines.slice(1)).toEqual([{
      text: 'You cannot publish without an answer to this required question. Keep what was published, or answer it again:',
      names: ['Country (Study)'],
    }]);
  });

  it('asks nothing when nothing is open', () => {
    expect(finishQuestion(gaps({}), true)).toBeNull();
  });
});

it.each([['extraction', 'form'], ['qa', 'assessment']] as const)('starting consensus in %s names the %s that can be reopened', (kind, name) => {
  for (const othersLeft of [true, false]) {
    expect(startConsensusQuestion(kind, {ready: 1, expected: 2, othersLeft})?.lines.at(-1)).toMatch(new RegExp(`unless you reopen the ${name}\\.$`));
  }
});
