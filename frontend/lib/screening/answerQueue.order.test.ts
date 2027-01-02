/** A person's own sorted list: a new one changes what comes next, never what is on screen. */
import {beforeEach, describe, expect, it} from 'vitest';

import {
  list,
  NAMES,
  offline,
  open,
  pass,
  press,
  queue,
  ref,
  rows,
  server,
  setUpAnswerServer,
  sort,
} from '@/test/helpers/answerQueueServer';

setUpAnswerServer();

const ahead = () => queue.snapshot().ahead.map(({id}) => id);

describe('nobody has come to the open record yet', () => {
  it('the first of the newest list is open, and the list is the same read again', () => {
    sort('A', 'r9', 'r5');
    expect(open()).toBe('r9');
    const {turn} = queue.snapshot();
    list();
    expect(queue.snapshot()).toMatchObject({open: {id: 'r9'}, turn});
    sort('B', 'r5', 'r9');
    expect(open()).toBe('r5');
  });

  it('full texts that come one by one: Start opens the first of the list, also after one left it and came back', () => {
    const listed = (...ids: string[]) =>
      queue.list({
        records: ids.map((id) => ({...ref(id), awaitsMe: true, queued: true})),
        order: null,
        undoable: null,
        started: true,
        begun: queue.mark(),
      });
    listed();
    expect(open()).toBeNull();
    listed('r5');
    listed('r3', 'r5');
    expect(open()).toBe('r3');
    listed('r5', 'r8');
    expect(queue.snapshot()).toMatchObject({open: {id: 'r5'}, notice: null});
    listed('r3', 'r5', 'r8');
    expect(open()).toBe('r3');
    queue.shown();
    listed('r1', 'r3', 'r5', 'r8');
    expect(open()).toBe('r3');
  });

  it('a record the person went to stays, though it has not been read yet', () => {
    queue.step(1);
    sort('A', 'r9');
    expect(open()).toBe('r2');
  });
});

describe('a new order arrives', () => {
  beforeEach(() => queue.shown());

  it('the open record stays, with its note, and the next is the first of the new list', async () => {
    press('exclude');
    await pass(300);
    queue.keepNote('r2', 'small');
    const {turn} = queue.snapshot();
    sort('A', 'r9', 'r5');
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, turn, notes: {r2: 'small'}});
    expect(ahead()).toEqual(['r9', 'r5', 'r3']);
    press('include');
    expect(open()).toBe('r9');
    press('include');
    expect(open()).toBe('r5');
  });

  it('while a note is typed: it stays, also after the field is left', () => {
    queue.hold(true);
    queue.keepNote('r1', 'sm');
    sort('A', 'r9');
    queue.keepNote('r1', 'small');
    queue.hold(false);
    expect(queue.snapshot()).toMatchObject({open: {id: 'r1'}, notes: {r1: 'small'}});
  });

  it('with one answer sending and one waiting: both are stored, each on its own record', async () => {
    press('exclude');
    press('maybe');
    expect(queue.snapshot().saving).toBe(true);
    sort('A', 'r9', 'r2', 'r1');
    expect(open()).toBe('r3');
    await pass(700);
    expect(server.log).toEqual(['r1:exclude', 'r2:maybe']);
    press('include');
    expect(open()).toBe('r9');
  });

  it('after a failure: the failed record comes back, then the new list', async () => {
    server.failures = [{error: offline()}];
    press('exclude');
    sort('A', 'r9', 'r5');
    await pass(300);
    expect(queue.snapshot()).toMatchObject({open: {id: 'r1'}, failed: {record: {id: 'r1'}}});
    void queue.retry();
    await pass(700);
    expect(server.log).toEqual(['r1:exclude']);
    expect(open()).toBe('r9');
  });

  it('Undo opens the undone record, then the person is back where they were, and the new list goes on', async () => {
    press('exclude');
    await pass(300);
    sort('A', 'r9', 'r5');
    void queue.undo();
    await pass(300);
    expect(open()).toBe('r1');
    press('include');
    expect(open()).toBe('r2');
    press('include');
    expect(open()).toBe('r9');
  });

  it('an undone record that is not listed any more leads into the new list too', async () => {
    press('exclude');
    await pass(300);
    server.gone.add('r1');
    sort('A', 'r9', 'r5');
    void queue.undo();
    await pass(300);
    expect(queue.snapshot().open).toMatchObject({id: 'r1', order: null});
    press('include');
    press('include');
    expect(open()).toBe('r9');
  });

  it('the same order read again moves nothing', () => {
    sort('A', 'r9', 'r5');
    queue.step(1);
    queue.step(1);
    const before = queue.snapshot();
    list();
    expect(queue.snapshot()).toMatchObject({open: before.open, turn: before.turn, ahead: before.ahead});
  });

  it('a record imported before the open one in the same order does not make the next one be skipped', () => {
    sort('A', 'r9', 'r5');
    queue.step(1);
    queue.step(1);
    expect(open()).toBe('r5');
    server.sorted = {at: 'A', ids: ['r12', 'r11', 'r10', 'r9', 'r5', 'r8', 'r7']};
    list();
    expect(ahead()[0]).toBe('r8');
  });
});

it('records removed before the open one, same order: the next one is still the next', () => {
  for (let steps = 0; steps < 4; steps += 1) queue.step(1);
  expect(open()).toBe('r5');
  const left = ['r3', 'r4', 'r5', 'r6', 'r7', 'r8'];
  queue.list({
    records: left.map((id, rank) => ({...ref(id), rank, awaitsMe: true, queued: true})),
    order: null,
    undoable: null,
    started: true,
    begun: queue.mark(),
  });
  expect(ahead()[0]).toBe('r6');
  queue.step(1);
  expect(open()).toBe('r6');
});

describe('K after a new order', () => {
  it('opens the record last passed with J, then the one before it, and J goes into the new list', () => {
    queue.step(1);
    queue.step(1);
    sort('A', 'r9', 'r5');
    queue.step(-1);
    expect(open()).toBe('r2');
    queue.step(-1);
    expect(open()).toBe('r1');
    queue.step(-1);
    expect(open()).toBe('r1');
    queue.step(1);
    expect(open()).toBe('r9');
    queue.step(-1);
    expect(open()).toBe('r1');
  });

  it('with none passed it does nothing', async () => {
    press('exclude');
    await pass(300);
    sort('A', 'r9');
    queue.step(-1);
    expect(open()).toBe('r2');
  });

  it('a record passed that waits no more is left out', () => {
    queue.step(1);
    queue.step(1);
    server.byOthers.add('r2');
    sort('A', 'r9');
    queue.step(-1);
    expect(open()).toBe('r1');
  });

  it('from an undone record at the start of the same order it does not go forward', async () => {
    press('exclude');
    await pass(300);
    queue.step(1);
    queue.step(1);
    void queue.undo();
    await pass(300);
    expect(open()).toBe('r1');
    queue.step(-1);
    expect(open()).toBe('r1');
  });

  it('in one order it stops at the first record, as before', () => {
    queue.step(1);
    queue.step(1);
    queue.step(-1);
    queue.step(-1);
    queue.step(-1);
    expect(open()).toBe('r1');
  });
});

describe('the mark of an answer', () => {
  beforeEach(() => queue.shown());

  it('the record open when the first order arrives sends none, the next one does', async () => {
    sort('A', 'r9', 'r5');
    press('exclude');
    await pass(300);
    press('exclude');
    await pass(300);
    expect(server.marks).toEqual(['r1:left out', 'r9:true']);
  });

  it('the record open when sorting is turned off sends it, the next one does not', async () => {
    sort('A', 'r9', 'r5');
    press('exclude');
    await pass(300);
    expect(open()).toBe('r9');
    server.sorted = null;
    list();
    expect(open()).toBe('r9');
    press('exclude');
    expect(open()).toBe('r2');
    await pass(300);
    press('exclude');
    await pass(300);
    expect(server.marks).toEqual(['r1:left out', 'r9:true', 'r2:left out']);
  });

  it('a record that the random list brought keeps that when J, K or Undo brings it back', async () => {
    queue.step(1);
    sort('A', 'r9', 'r5');
    queue.step(-1);
    press('include');
    await pass(300);
    expect(server.marks).toEqual(['r1:left out']);
  });

  it('a failed answer sent again keeps the mark of its record, and so does another answer in its place', async () => {
    sort('A', 'r9', 'r5');
    press('exclude');
    await pass(300);
    server.failures = [{error: offline()}, {error: offline()}];
    press('exclude');
    await pass(300);
    server.sorted = null;
    list();
    void queue.retry();
    await pass(700);
    expect(queue.snapshot().failed).not.toBeNull();
    // Given from a list, on the record that is not saved.
    void queue.change(ref('r9'), {decision: 'include'});
    await pass(700);
    expect(server.marks).toEqual(['r1:left out', 'r9:true']);
  });

  it('Look again sends no such field', async () => {
    sort('A', 'r9', 'r5');
    press('exclude');
    await pass(300);
    void queue.change(ref('r4'), {decision: 'include'});
    await pass(300);
    void queue.change(ref('r1'), {decision: 'include'});
    await pass(300);
    expect(server.marks).toEqual(['r1:left out', 'r4:left out', 'r1:left out']);
  });

  it('an answer from a list does not move its record in the queue', async () => {
    sort('A', 'r9', 'r5');
    void queue.change(ref('r5'), {decision: 'include'});
    await pass(300);
    void queue.undo();
    await pass(300);
    expect(queue.snapshot().open).toMatchObject({id: 'r5', rank: 1, order: 'A'});
  });
});

describe('the records start to go by AI match', () => {
  const byMatch = (...first: string[]) => {
    const ids = [...first, ...NAMES.filter((id) => !first.includes(id))];
    queue.list({
      records: rows().map((row) => ({...row, rank: ids.indexOf(row.id), order: 'ai-1', by: 'match' as const})),
      order: 'ai-1',
      by: 'match',
      undoable: server.undoable(),
      started: true,
      begun: queue.mark(),
    });
  };

  it('a record that no screen has shown gives way, one that was shown stays', () => {
    byMatch('r9');
    expect(open()).toBe('r9');
    queue.shown();
    list();
    expect(open()).toBe('r9');
  });

  it('a record whose note is being typed stays', () => {
    queue.hold(true);
    queue.keepNote('r1', 'sm');
    byMatch('r9');
    expect(open()).toBe('r1');
    queue.hold(false);
    expect(queue.snapshot()).toMatchObject({open: {id: 'r1'}, notes: {r1: 'sm'}});
  });

  it('the record that Undo brought back stays', async () => {
    press('exclude');
    await pass(300);
    void queue.undo();
    await pass(300);
    expect(open()).toBe('r1');
    byMatch('r9');
    expect(open()).toBe('r1');
  });
});
