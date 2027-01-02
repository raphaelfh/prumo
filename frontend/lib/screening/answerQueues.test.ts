/** One queue per person, project and phase, and what leaves with the account. */
import {describe, expect, it, vi} from 'vitest';

import {createAnswerQueue} from '@/lib/screening/answerQueue';
import type {AnswerQueueDeps} from '@/lib/screening/answerQueueTypes';
import {
  answerQueueOf,
  anyUnsavedAnswer,
  anyUnsavedNote,
  clearAnswerQueues,
  watchRefusals,
  watchUnsavedAnswers,
} from '@/lib/screening/answerQueues';
import {
  pass,
  press,
  queue,
  server,
  tooMany,
  setUpAnswerServer,
} from '@/test/helpers/answerQueueServer';

setUpAnswerServer();

describe('one queue per person, project and phase', () => {
  const make = () => queue;

  it('is the same one every time, and tells when an answer is unsaved', async () => {
    const heard = vi.fn();
    const stop = watchUnsavedAnswers(heard);
    expect(answerQueueOf('u1', 'p1', 'title_abstract', make)).toBe(answerQueueOf('u1', 'p1', 'title_abstract', () => createAnswerQueue(null as never)));
    expect(anyUnsavedAnswer()).toBe(false);
    press('exclude');
    expect(anyUnsavedAnswer()).toBe(true);
    expect(heard).toHaveBeenCalled();
    await pass(300);
    expect(anyUnsavedAnswer()).toBe(false);
    stop();
  });

  it('full text has its own, and an unsaved answer of either phase counts', async () => {
    const other = createAnswerQueue({now: () => 0, ended: () => undefined} as AnswerQueueDeps);
    expect(answerQueueOf('u1', 'p1', 'title_abstract', () => other)).toBe(other);
    expect(answerQueueOf('u1', 'p1', 'full_text', make)).toBe(queue);
    press('exclude', {exclusionReason: 'Wrong outcome'});
    expect(other.snapshot().unsaved).toBe(false);
    expect(anyUnsavedAnswer()).toBe(true);
    await pass(300);
    expect(anyUnsavedAnswer()).toBe(false);
  });

  it('a note counts from its first letter until its answer is stored', async () => {
    answerQueueOf('u1', 'p1', 'title_abstract', make);
    queue.keepNote('r1', ' ');
    expect(anyUnsavedNote()).toBe(false);
    queue.keepNote('r1', 'Small sample');
    expect([anyUnsavedNote(), anyUnsavedAnswer()]).toEqual([true, false]);
    press('exclude', {note: 'Small sample'});
    await pass(300);
    expect(anyUnsavedNote()).toBe(false);
  });

  it('tells each refusal once, before the answers count as saved', async () => {
    answerQueueOf('u1', 'p1', 'title_abstract', make);
    const heard: Array<[string, boolean]> = [];
    const stop = watchRefusals(({record}) => heard.push([record.id, queue.snapshot().unsaved]));
    const order: string[] = [];
    const stopBoth = [watchRefusals(() => order.push('refused')), watchUnsavedAnswers(() => order.push('unsaved'))];
    server.byOthers.add('r1');
    press('exclude');
    press('include');
    order.length = 0;
    await pass(300);
    expect(order).toEqual(['refused', 'unsaved']);
    await pass(700);
    expect(heard).toEqual([['r1', true]]);
    [stop, ...stopBoth].forEach((end) => end());
  });

  it('another account sends nothing and sees nothing', async () => {
    answerQueueOf('u1', 'p1', 'title_abstract', make);
    press('exclude');
    press('include');
    const undone = queue.undo();
    clearAnswerQueues();
    expect(anyUnsavedAnswer()).toBe(false);
    await expect(undone).resolves.toBe(false);
    await pass(60_000);
    expect(server.requests).toEqual(['send r1']); // on its way before the change
    expect(queue.snapshot()).toMatchObject({open: null, failed: null, undoable: null, notice: null, ahead: []});
    expect(server.reads).toEqual([]);
  });

  it('sends nothing again after the account changed during the wait of a 429', async () => {
    answerQueueOf('u1', 'p1', 'title_abstract', make);
    server.failures = [{error: tooMany()}];
    press('exclude');
    await pass(1000);
    clearAnswerQueues();
    await pass(60_000);
    expect(server.requests).toEqual(['send r1']);
  });
});
