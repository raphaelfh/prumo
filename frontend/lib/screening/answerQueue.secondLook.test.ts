/** Keep on a record of Second look that the AI put there: it has to be stored, and only once. */
import {describe, expect, it} from 'vitest';

import {offline, open, pass, press, queue, ref, refusal, server, setUpAnswerServer} from '@/test/helpers/answerQueueServer';

setUpAnswerServer();

/** r1 is excluded, and the reason to look at it again was served. */
async function excluded() {
  press('exclude');
  await pass(1_000);
  return server.counted.get('r1')!.id;
}

describe('Keep through the door of an answer', () => {
  it('stores the same answer as a new row', async () => {
    const id = await excluded();
    const kept = queue.change(ref('r1'), {decision: 'exclude', confirms: id});
    await pass(1_000);
    expect(await kept).toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r1:exclude']);
    expect(server.counted.get('r1')!.id).not.toBe(id);
  });

  it('a lost reply to Keep is not sent as a second one', async () => {
    const id = await excluded();
    server.failures = [{error: offline(), stored: true}];
    void queue.change(ref('r1'), {decision: 'exclude', confirms: id});
    await pass(1_000);
    expect(queue.snapshot().failed?.record.id).toBe('r1');
    const again = queue.retry();
    await pass(1_000);
    expect(await again).toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r1:exclude']);
  });

  it('a Keep that never arrived is sent by Retry, though the same answer stands', async () => {
    const id = await excluded();
    server.failures = [{error: offline()}];
    void queue.change(ref('r1'), {decision: 'exclude', confirms: id});
    await pass(1_000);
    void queue.retry();
    await pass(1_000);
    expect(queue.snapshot().failed).toBeNull();
    expect(server.log).toEqual(['r1:exclude', 'r1:exclude']);
  });

  it('without the door nothing names an answer', async () => {
    await excluded();
    void queue.change(ref('r1'), {decision: 'exclude'});
    await pass(1_000);
    expect(server.log).toEqual(['r1:exclude']);
    expect(open()).toBe('r2');
  });
});

describe('Keep through the door of a ruling', () => {
  const on = {ruledOn: ['d1', 'd2'], seen: null, door: true};

  it('is given again after a refusal while the same ruling stands, though the record says that it takes none', async () => {
    server.byOthers.add('r1');
    server.failures = [{error: refusal('SCREENING_STALE_DECISIONS')}];
    void queue.rule(ref('r1'), {decision: 'exclude', ...on});
    await pass(1_000);
    expect(queue.snapshot().failed).toMatchObject({kind: 'ruling', retry: false, on});
  });

  it('is refused once another ruling stands', async () => {
    server.byOthers.add('r1');
    server.colleagueRules('r1', 'exclude');
    server.failures = [{error: refusal('SCREENING_STALE_DECISIONS')}];
    void queue.rule(ref('r1'), {decision: 'exclude', ...on});
    await pass(1_000);
    expect(queue.snapshot().failed).toBeNull();
    expect(queue.snapshot().notice).toMatchObject({kind: 'refused'});
  });

  it('a lost reply is not sent as a second one', async () => {
    server.byOthers.add('r1');
    server.failures = [{error: offline(), stored: true}];
    void queue.rule(ref('r1'), {decision: 'exclude', ...on});
    await pass(1_000);
    void queue.retry();
    await pass(1_000);
    expect(server.log).toEqual(['r1:ruled exclude']);
  });
});
