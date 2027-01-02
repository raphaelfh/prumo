import { waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { landOnQuestion } from './questionRow';

const Q = { instanceId: 'i', fieldId: 'a' };

function opening() {
  let finish = () => {};
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  document.body.innerHTML = '<div role="region"><div id="review-question-i_a" tabindex="-1"><input></div></div><button>elsewhere</button>';
  const region = document.querySelector('[role="region"]')!;
  region.getAnimations = () => [{ finished } as unknown as Animation];
  const scroll = vi.fn();
  document.getElementById('review-question-i_a')!.scrollIntoView = scroll;
  return { scroll, finish };
}

describe('landOnQuestion', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('centres again once a section that was closed has its full height', async () => {
    const { scroll, finish } = opening();
    const onRecentre = vi.fn();
    expect(landOnQuestion(Q, 'control', onRecentre)).toBe(true);
    expect(document.querySelector('input')).toHaveFocus();
    expect(scroll).toHaveBeenCalledTimes(1);
    expect(onRecentre).not.toHaveBeenCalled();
    finish();
    await waitFor(() => expect(scroll).toHaveBeenCalledTimes(2));
    expect(onRecentre).toHaveBeenCalledOnce();
  });

  it('does not pull back a person who has moved on meanwhile', async () => {
    const { scroll, finish } = opening();
    landOnQuestion(Q, 'control');
    document.querySelector('button')!.focus();
    finish();
    // Past the frame that would have scrolled.
    await new Promise((r) => setTimeout(r, 50));
    expect(scroll).toHaveBeenCalledTimes(1);
  });
});
