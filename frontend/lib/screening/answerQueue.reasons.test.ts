/** The exclusion reason that goes with an answer, and Skip: what full text adds to the queue. */
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {answerErrorMessage} from '@/lib/screening/errors';
import {noticeText} from '@/lib/screening/notices';
import {
  list,
  NAMES,
  offline,
  open,
  pass,
  press,
  queue,
  ref,
  server,
  setUpAnswerServer,
} from '@/test/helpers/answerQueueServer';

setUpAnswerServer();

const OUTCOME = 'Wrong outcome';
const POPULATION = 'Wrong population';
const said = () => noticeText(queue.snapshot().notice!);

describe('the reason of an answer', () => {
  it('goes with it, and Retry sends the same one', async () => {
    server.failures = [{error: offline()}];
    press('exclude', {exclusionReason: OUTCOME});
    expect(queue.snapshot().given).toMatchObject({decision: 'exclude', exclusionReason: OUTCOME});
    await pass(300);
    expect(queue.snapshot().failed).toMatchObject({decision: 'exclude', exclusionReason: OUTCOME, retry: true});
    queue.keepNote('r1', 'A note.');
    void queue.retry();
    await pass(600);
    expect(server.log).toEqual([`r1:exclude, ${OUTCOME}`]);
    expect(server.counted.get('r1')).toMatchObject({exclusion_reason: OUTCOME, rationale: 'A note.'});
    expect(said()).toBe('R1: Exclude, Wrong outcome saved');
  });

  it('after a lost reply, the same answer with another reason is not taken as stored', async () => {
    server.failures = [{error: offline(), stored: true}];
    press('exclude', {exclusionReason: OUTCOME});
    await pass(300);
    expect(press('exclude', {exclusionReason: POPULATION})).toBe(true);
    await pass(600);
    expect(server.log).toEqual([`r1:exclude, ${OUTCOME}`, `r1:exclude, ${POPULATION}`]);
    expect(queue.snapshot().failed).toBeNull();
  });

  it('…and the one that did arrive is taken back first when two people decide', async () => {
    server.twoPeople = true;
    server.failures = [{error: offline(), stored: true}];
    press('exclude', {exclusionReason: OUTCOME});
    await pass(300);
    press('exclude', {exclusionReason: POPULATION});
    await pass(900);
    expect(server.log).toEqual([`r1:exclude, ${OUTCOME}`, 'r1:undo', `r1:exclude, ${POPULATION}`]);
  });

  it('…while the same reason is stored once', async () => {
    server.failures = [{error: offline(), stored: true}];
    press('exclude', {exclusionReason: OUTCOME});
    await pass(300);
    void queue.retry();
    await pass(600);
    expect(server.log).toEqual([`r1:exclude, ${OUTCOME}`]);
    expect(server.requests).toEqual(['send r1', 'check r1']);
  });

  it('one the protocol no longer has: the record is read again and Retry is not offered', async () => {
    server.reasons = [OUTCOME];
    press('exclude', {exclusionReason: POPULATION});
    await pass(600);
    expect(server.requests).toEqual(['send r1', 'check r1']);
    const {failed} = queue.snapshot();
    expect(failed).toMatchObject({record: {id: 'r1'}, exclusionReason: POPULATION, retry: false});
    expect(answerErrorMessage(failed!.error)).toBe("The protocol's exclusion reasons changed. Pick again.");
    expect(open()).toBe('r1');
    await expect(queue.retry()).resolves.toBe(false);

    press('exclude', {exclusionReason: OUTCOME});
    await pass(600);
    expect(server.log).toEqual([`r1:exclude, ${OUTCOME}`]);
    expect(open()).toBe('r2');
  });
});

describe("a colleague's ruling with another reason", () => {
  beforeEach(() => {
    server.canResolve = true;
  });
  const rule = (reason: string) =>
    queue.rule(ref('r1'), {decision: 'exclude', exclusionReason: reason, ruledOn: ['d1', 'd2'], seen: null});
  const THEIRS = 'A colleague settled this article as Exclude, Wrong population, meanwhile.';

  it('made before mine arrives is not taken as the same, and the text names that reason', async () => {
    void rule(OUTCOME);
    server.colleagueRules('r1', 'exclude', POPULATION);
    await pass(600);
    const {failed} = queue.snapshot();
    expect(failed).toMatchObject({kind: 'ruling', exclusionReason: OUTCOME, retry: false});
    expect(answerErrorMessage(failed!.error)).toBe(THEIRS);
    expect(server.log).toEqual([]);
  });

  it('nor when Retry finds it', async () => {
    server.failures = [{error: offline()}];
    void rule(OUTCOME);
    await pass(300);
    server.colleagueRules('r1', 'exclude', POPULATION);
    void queue.retry();
    await pass(1200);
    expect(answerErrorMessage(queue.snapshot().failed!.error)).toBe(THEIRS);
    expect(server.log).toEqual([]);
  });

  it('with the same reason it is the same', async () => {
    void rule(OUTCOME);
    server.colleagueRules('r1', 'exclude', OUTCOME);
    await pass(600);
    expect(queue.snapshot().failed).toBeNull();
    expect(said()).toBe('R1: A colleague settled this article the same way.');
  });

  it('a ruling of mine that did arrive with another reason is replaced', async () => {
    server.failures = [{error: offline(), stored: true}];
    void rule(OUTCOME);
    await pass(300);
    void rule(POPULATION);
    await pass(600);
    expect(server.log).toEqual([`r1:ruled exclude, ${OUTCOME}`, `r1:ruled exclude, ${POPULATION}`]);
    expect(queue.snapshot().failed).toBeNull();
  });
});

// Title/abstract sends no reason, but an older ruling there may hold one.
describe('a ruling given without a reason, where the one that stands has one', () => {
  beforeEach(() => {
    server.canResolve = true;
  });

  it('Keep after a ruling that failed sends nothing: the reason still stands', async () => {
    server.colleagueRules('r1', 'exclude', POPULATION);
    server.failures = [{error: offline()}];
    void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2'], seen: 'theirs1'});
    await pass(300);
    const kept = queue.rule(ref('r1'), {decision: 'exclude', ruledOn: ['d1', 'd2'], seen: 'theirs1', keeps: true});
    await pass(600);
    await expect(kept).resolves.toBe(true);
    expect(server.log).toEqual([]);
    expect(server.settled.get('r1')).toMatchObject({decision: 'exclude', exclusion_reason: POPULATION});
  });

  it('a colleague who excluded it meanwhile settled it the same way', async () => {
    void queue.rule(ref('r1'), {decision: 'exclude', ruledOn: ['d1', 'd2'], seen: null});
    server.colleagueRules('r1', 'exclude', POPULATION);
    await pass(600);
    expect(queue.snapshot().failed).toBeNull();
    expect(said()).toBe('R1: A colleague settled this article the same way.');
  });
});

describe('skip', () => {
  it('opens the next, then the first skipped, and stores nothing', async () => {
    press('include');
    await pass(400);
    for (const id of NAMES.slice(1)) {
      expect(open()).toBe(id);
      queue.skip();
    }
    expect(open()).toBe('r2');
    expect(server.requests).toEqual(['send r1']);
    // A skipped one is answered as any other.
    press('exclude');
    await pass(400);
    expect(server.log).toEqual(['r1:include', 'r2:exclude']);
    expect(open()).toBe('r3');
  });

  it('alone, it stays', () => {
    NAMES.slice(1).forEach((id) => server.byOthers.add(id));
    list();
    const {turn} = queue.snapshot();
    queue.skip();
    expect(queue.snapshot()).toMatchObject({open: {id: 'r1'}, turn});
  });

  it('does nothing while an answer that is not saved holds the queue', async () => {
    server.failures = [{error: offline()}];
    press('include');
    await pass(300);
    const told = vi.fn();
    queue.subscribe(told);
    queue.skip();
    expect(open()).toBe('r1');
    expect(told).not.toHaveBeenCalled();
  });
});
