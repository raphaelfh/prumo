/** Answers one after another, what fails and comes back, undo, and what the server says meanwhile. */
import {describe, expect, it} from 'vitest';

import {
  list,
  NAMES,
  offline,
  open,
  pass,
  press,
  queue,
  refusal,
  rows,
  server,
  start,
  tooMany,
  setUpAnswerServer,
} from '@/test/helpers/answerQueueServer';

setUpAnswerServer();

describe('saving in order', () => {
  it('ten answers, one every 400 ms, 300 ms per save: ten stored, in order, one at a time', async () => {
    for (let n = 0; n < 10; n += 1) {
      expect(press('exclude')).toBe(true);
      await pass(400);
    }
    expect(server.log).toEqual(NAMES.slice(0, 10).map((id) => `${id}:exclude`));
    expect(server.mostAtOnce).toBe(1);
    expect(queue.snapshot().unsaved).toBe(false);
  });

  it('with 2 s per save the third press is refused, says Saving and stays on its record', async () => {
    server.latency = 2000;
    press('exclude');
    await pass(400);
    press('maybe');
    await pass(400);
    expect(queue.snapshot().saving).toBe(true);
    expect(press('include')).toBe(false);
    expect(open()).toBe('r3');

    await pass(1200);
    expect(queue.snapshot().saving).toBe(false);
    expect(press('include')).toBe(true);
    await pass(6000);
    expect(server.log).toEqual(['r1:exclude', 'r2:maybe', 'r3:include']);
  });

  it('an answer for a record that is not the open one is not taken', async () => {
    press('exclude');
    expect(queue.answer('r1', {decision: 'include'})).toBe(false);
    expect(queue.answer('r3', {decision: 'include'})).toBe(false);
    await pass(1000);
    expect(server.log).toEqual(['r1:exclude']);
  });

  it('a note is sent trimmed, and a blank one as none', async () => {
    press('exclude', {note: '  '});
    await pass(300);
    press('exclude', {note: ' why '});
    await pass(300);
    expect([server.counted.get('r1')!.rationale, server.counted.get('r2')!.rationale]).toEqual([null, 'why']);
  });

  it('J and K move without answering', async () => {
    queue.step(1);
    queue.step(1);
    expect(open()).toBe('r3');
    queue.step(-1);
    expect(open()).toBe('r2');
    press('include');
    expect(open()).toBe('r3');
    await pass(300);
    expect(server.log).toEqual(['r2:include']);
  });
});

describe('a save that fails', () => {
  it('brings its record back, and the next answer is not sent until Retry works', async () => {
    server.failures = [{error: offline()}];
    press('exclude');
    press('include');
    const {turn} = queue.snapshot();
    await pass(300);
    expect(queue.snapshot()).toMatchObject({open: {id: 'r1'}, failed: {record: {id: 'r1'}, decision: 'exclude', retry: true}});
    expect(queue.snapshot().turn).toBeGreaterThan(turn);
    await pass(10_000);
    expect(server.log).toEqual([]);

    const retried = queue.retry();
    expect(open()).toBe('r1');
    await pass(900);
    await expect(retried).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:include']);
    expect(open()).toBe('r3');
  });

  it('Retry after a lost response sends nothing twice', async () => {
    server.failures = [{error: offline(), stored: true}];
    press('exclude');
    await pass(300);
    void queue.retry();
    await pass(1000);
    expect(server.requests).toEqual(['send r1', 'check r1']);
    expect(server.log).toEqual(['r1:exclude']);
    expect(queue.snapshot()).toMatchObject({failed: null, open: {id: 'r2'}, undoable: {assignment_id: 'r1'}});
  });

  it('a Retry without a network fails again and keeps the answer', async () => {
    server.failures = [{error: offline()}, {error: offline()}];
    press('exclude');
    await pass(300);
    void queue.retry();
    await pass(600);
    expect(queue.snapshot()).toMatchObject({failed: {record: {id: 'r1'}, decision: 'exclude'}, open: {id: 'r1'}});
    void queue.retry();
    await pass(600);
    expect(server.log).toEqual(['r1:exclude']);
  });

  it.each([false, true])('Retry sends the note as it reads now, not as it was (two people: %s)', async (twoPeople) => {
    server.twoPeople = twoPeople;
    server.failures = [{error: offline(), stored: true}];
    queue.keepNote('r1', 'Small');
    press('exclude', {note: 'Small'});
    await pass(300);
    queue.keepNote('r1', 'Small sample');
    void queue.retry();
    await pass(900);
    expect(server.counted.get('r1')).toMatchObject({decision: 'exclude', rationale: 'Small sample'});
    expect(queue.snapshot()).toMatchObject({failed: null, notes: {}});
  });

  it('another answer replaces the unsaved one', async () => {
    server.failures = [{error: offline()}];
    press('exclude');
    await pass(300);
    expect(press('include')).toBe(true);
    await pass(600);
    expect(server.log).toEqual(['r1:include']);
    expect(open()).toBe('r2');
  });

  it('replaces also the one that did arrive, when two people decide and it cannot be answered again', async () => {
    server.twoPeople = true;
    server.failures = [{error: offline(), stored: true}];
    press('exclude');
    await pass(300);
    press('include');
    await pass(2000);
    expect(server.log).toEqual(['r1:exclude', 'r1:undo', 'r1:include']);
    expect(server.counted.get('r1')!.decision).toBe('include');
  });

  it('never takes back an answer it did not send itself', async () => {
    server.twoPeople = true;
    server.failures = [{error: offline()}];
    press('exclude');
    await pass(300);
    server.store('r1', {decision: 'maybe'}); // another tab
    void queue.retry();
    await pass(2000);
    expect(server.log).toEqual(['r1:maybe']);
    expect(queue.snapshot()).toMatchObject({failed: null, notice: {kind: 'refused', record: {id: 'r1'}}});
  });

  it('while a note is typed the screen does not switch; the record comes back when the field is left', async () => {
    server.failures = [{error: offline()}];
    press('exclude');
    queue.hold(true);
    await pass(300);
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, failed: {record: {id: 'r1'}}});
    expect(press('include')).toBe(false);
    queue.hold(false);
    expect(open()).toBe('r1');
  });

  it('429 is sent again by itself, and is Not saved after 60 s', async () => {
    server.failures = [{error: tooMany()}, {error: tooMany()}];
    press('exclude');
    await pass(6000);
    expect(queue.snapshot()).toMatchObject({failed: null, unsaved: true});
    await pass(5000);
    expect(server.log).toEqual(['r1:exclude']);

    server.failures = Array.from({length: 40}, () => ({error: tooMany()}));
    press('include');
    await pass(58_000);
    expect(queue.snapshot().failed).toBeNull();
    await pass(10_000);
    expect(queue.snapshot().failed).toMatchObject({record: {id: 'r2'}, retry: true});
    const sent = server.requests.length;
    await pass(30_000);
    expect(server.requests).toHaveLength(sent);
  });

  it('a refusal nobody knows keeps the answer', async () => {
    server.failures = [{error: refusal('SOMETHING_NEW')}];
    press('exclude');
    await pass(300);
    expect(queue.snapshot()).toMatchObject({failed: {record: {id: 'r1'}, decision: 'exclude'}, open: {id: 'r1'}});
  });

  it('an answer given on something that changed reads the record again, and has to be given again', async () => {
    server.reasons = ['New'];
    press('exclude', {exclusionReason: 'Old'});
    press('include');
    await pass(600);
    expect(server.requests).toEqual(['send r1', 'check r1']);
    expect(queue.snapshot()).toMatchObject({failed: {record: {id: 'r1'}, retry: false}, open: {id: 'r1'}});
    await expect(queue.retry()).resolves.toBe(false);

    press('exclude', {exclusionReason: 'New'});
    await pass(900);
    expect(server.log).toEqual(['r1:exclude, New', 'r2:include']);
  });
});

describe('what the reading screen shows meanwhile', () => {
  it('names the answer on its way, the one Undo would take back', async () => {
    expect(queue.snapshot().given).toBeNull();
    press('exclude');
    expect(queue.snapshot().given).toEqual({record: expect.objectContaining({id: 'r1'}), decision: 'exclude', exclusionReason: null});
    press('include');
    expect(queue.snapshot().given).toMatchObject({record: {id: 'r2'}, decision: 'include'});
    await pass(700);
    expect(queue.snapshot().given).toBeNull();
  });

  it('keeps a note by record until its answer is stored', async () => {
    queue.keepNote('r1', ' Small sample ');
    queue.step(1);
    queue.keepNote('r2', 'about r2');
    queue.step(-1);
    const both = {r1: ' Small sample ', r2: 'about r2'};
    expect(queue.snapshot().notes).toEqual(both);

    server.failures = [{error: offline()}];
    press('exclude', {note: queue.snapshot().notes.r1});
    await pass(300);
    expect(queue.snapshot()).toMatchObject({open: {id: 'r1'}, notes: both});
    void queue.retry();
    await pass(700);
    expect(server.counted.get('r1')!.rationale).toBe('Small sample');
    expect(queue.snapshot().open?.id).toBe('r2');
    expect(queue.snapshot().notes).toEqual({r2: 'about r2'});
    void queue.undo();
    await pass(300);
    expect(queue.snapshot().open?.id).toBe('r1');
    expect(queue.snapshot().notes).toEqual({r1: 'Small sample', r2: 'about r2'});
  });

  it('says when the open record is about to give its place: its own save, or an undo', async () => {
    press('exclude');
    expect(queue.snapshot().leaving).toBe(false); // r2 stays
    await pass(400);
    void queue.undo();
    expect(queue.snapshot().leaving).toBe(true);
    await pass(300);
    expect(queue.snapshot().leaving).toBe(false);
    server.failures = [{error: offline()}];
    press('exclude');
    await pass(300);
    void queue.retry();
    expect(queue.snapshot()).toMatchObject({open: {id: 'r1'}, leaving: true});
  });

  it('a record that cannot be read any more is said once, and the next loads', async () => {
    queue.lost('r1');
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, notice: {kind: 'gone', record: {id: 'r1'}}});
    expect(server.reads).toHaveLength(1);
    const {notice} = queue.snapshot();
    queue.lost('r3'); // read ahead: skipped without a word
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, notice});
    expect(queue.snapshot().ahead.map(({id}) => id)).toEqual(['r4', 'r5', 'r6']);
  });

  it('a record the list goes on offering is not asked for in circles', async () => {
    queue.lost('r1');
    list();
    queue.step(-1);
    queue.lost('r1');
    expect(server.reads).toHaveLength(1);
  });

  it('a list read that failed is known until one works', () => {
    expect(queue.snapshot().listStale).toBe(false);
    queue.unread();
    expect(queue.snapshot().listStale).toBe(true);
    press('exclude');
    expect(queue.snapshot().listStale).toBe(true);
    list();
    expect(queue.snapshot().listStale).toBe(false);
  });
});

describe('an answer on something that changed, whose record could not be read again', () => {
  it('says that failure, and Retry reads it', async () => {
    server.reasons = ['New'];
    server.failsChecks = 1;
    press('exclude', {exclusionReason: 'Old'});
    await pass(600);
    expect(queue.snapshot().failed).toMatchObject({retry: true, error: {code: 'NETWORK_ERROR'}});
    void queue.retry();
    await pass(1200);
    expect(queue.snapshot().failed).toMatchObject({retry: false, error: {code: 'SCREENING_UNKNOWN_EXCLUSION_REASON'}});
  });
});

describe('undo', () => {
  it('counts as unsaved until it has ended, also while the server asks to wait', async () => {
    press('exclude');
    await pass(400);
    expect(queue.snapshot().unsaved).toBe(false);
    server.failures = [{error: tooMany()}];
    void queue.undo();
    expect(queue.snapshot().unsaved).toBe(true);
    await pass(4000);
    expect(queue.snapshot().unsaved).toBe(true);
    await pass(2000);
    expect(server.log).toEqual(['r1:exclude', 'r1:undo']);
    expect(queue.snapshot().unsaved).toBe(false);
  });

  it('where the AI had decided, its decision stands again: nobody is asked, and nothing opens', async () => {
    press('exclude');
    server.byAi.add('r1');
    await pass(400);
    const undone = queue.undo();
    await pass(400);
    await expect(undone).resolves.toBe(false);
    expect(server.log).toEqual(['r1:exclude', 'r1:undo']);
    expect(open()).toBe('r2');
    expect(queue.snapshot()).toMatchObject({undoable: null, unsaved: false, notice: {kind: 'undone', record: {id: 'r1'}}});
    list();
    queue.step(-1);
    expect(open()).not.toBe('r1');
  });

  it('gives the note of the answer back, and the next answer carries what is there', async () => {
    queue.keepNote('r1', 'Check dose');
    press('include', {note: 'Check dose'});
    await pass(400);
    expect(queue.snapshot().notes).toEqual({});
    void queue.undo();
    await pass(400);
    expect(open()).toBe('r1');
    expect(queue.snapshot().notes).toEqual({r1: 'Check dose'});
  });

  it('gives back the note of an answer that was only read, and never over a newer one', async () => {
    for (const newer of [undefined, 'Newer']) {
      press('include', {note: 'Check dose'});
      await pass(400);
      const read = server.read('r1');
      queue.close();
      start(); // after a reload
      queue.seen(read);
      if (newer) queue.keepNote('r1', newer);
      void queue.undo();
      await pass(400);
      expect(queue.snapshot().notes).toEqual({r1: newer ?? 'Check dose'});
    }
  });

  it('U then I before the undo returns stores nothing on the next record', async () => {
    press('exclude');
    await pass(400);
    const undone = queue.undo();
    expect(open()).toBe('r2');
    expect(press('include')).toBe(false);
    await pass(300);
    await expect(undone).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r1:undo']);
    expect(open()).toBe('r1');
  });

  it('U during a save takes back that answer once it is stored', async () => {
    press('exclude');
    await pass(400);
    press('maybe');
    void queue.undo();
    expect(press('include')).toBe(false);
    await pass(600);
    expect(server.log).toEqual(['r1:exclude', 'r2:maybe', 'r2:undo']);
    expect(open()).toBe('r2');
  });

  it('U during a save that fails is dropped, and the failed record comes back', async () => {
    press('exclude');
    await pass(400);
    server.failures = [{error: offline()}];
    press('maybe');
    const undone = queue.undo();
    await pass(3000);
    await expect(undone).resolves.toBe(false);
    expect(server.log).toEqual(['r1:exclude']);
    expect(queue.snapshot()).toMatchObject({failed: {record: {id: 'r2'}}, open: {id: 'r2'}, saving: false});
  });

  it('U for an answer that is refused does not take back an earlier one', async () => {
    press('exclude');
    await pass(400);
    server.byOthers.add('r2');
    press('maybe');
    const undone = queue.undo();
    await pass(3000);
    await expect(undone).resolves.toBe(false);
    expect(server.log).toEqual(['r1:exclude']);
  });

  it('two undos in a row, and the queue goes on from where it was', async () => {
    press('exclude');
    await pass(400);
    press('exclude');
    await pass(400);
    queue.step(1); // r3 is left for later: the person is at r4
    void queue.undo();
    await pass(300);
    expect(open()).toBe('r2');
    void queue.undo();
    await pass(300);
    expect(open()).toBe('r1');
    expect(server.log.slice(2)).toEqual(['r2:undo', 'r1:undo']);

    press('include');
    expect(open()).toBe('r2');
    press('include');
    expect(open()).toBe('r4');
    await pass(600);
    expect(server.log.slice(4)).toEqual(['r1:include', 'r2:include']);
  });

  it('an undone record is in the queue again', async () => {
    press('exclude');
    await pass(400);
    void queue.undo();
    await pass(300);
    queue.step(1);
    expect(open()).toBe('r2');
    queue.step(-1);
    expect(open()).toBe('r1');
  });

  it('opens the undone record when nothing was left', async () => {
    NAMES.slice(1).forEach((id) => server.byOthers.add(id));
    list();
    press('exclude');
    await pass(300);
    expect(queue.snapshot()).toMatchObject({open: null, loaded: true});
    void queue.undo();
    await pass(300);
    expect(open()).toBe('r1');
  });

  it('a refused undo is said, and the list is read', async () => {
    press('exclude');
    await pass(400);
    server.store('r9', {decision: 'include'}); // another tab: r1 is not the last one any more
    void queue.undo();
    await pass(300);
    expect(queue.snapshot()).toMatchObject({notice: {kind: 'refused', record: {id: 'r1'}}, saving: false, open: {id: 'r2'}});
    expect(server.reads).toHaveLength(1);
  });

  it('an undo whose response was lost is not said as refused: its record opens', async () => {
    press('exclude');
    await pass(400);
    press('maybe');
    await pass(400);
    server.failures = [{error: offline(), stored: true}];
    const undone = queue.undo();
    await pass(600);
    await expect(undone).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:maybe', 'r2:undo']);
    // What Undo takes back next comes with the list.
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, notice: {kind: 'undone', record: {id: 'r2'}}, undoable: null});
    expect(server.reads).toHaveLength(1);
  });

  it('an undo that did not arrive is said, and the answer stays', async () => {
    press('exclude');
    await pass(400);
    server.failures = [{error: offline()}];
    const undone = queue.undo();
    await pass(600);
    await expect(undone).resolves.toBe(false);
    expect(queue.snapshot()).toMatchObject({
      open: {id: 'r2'},
      notice: {kind: 'refused', record: {id: 'r1'}},
      undoable: {assignment_id: 'r1'},
      saving: false,
    });
  });

  it('does nothing when there is nothing to take back', async () => {
    await expect(queue.undo()).resolves.toBe(false);
    expect(server.requests).toEqual([]);
  });
});

describe('what the server says about a record', () => {
  it('a full record is said once and the queue goes on', async () => {
    server.byOthers.add('r1');
    press('exclude');
    press('include');
    await pass(300);
    expect(queue.snapshot()).toMatchObject({failed: null, notice: {kind: 'refused', record: {id: 'r1'}}, open: {id: 'r3'}});
    await pass(300);
    expect(server.log).toEqual(['r2:include']);
  });

  it('a refused record does not come back from a list that was read before', async () => {
    const begun = queue.mark();
    const old = rows();
    server.byOthers.add('r1');
    press('exclude');
    await pass(300);
    queue.list({records: old, order: null, undoable: null, started: true, begun});
    queue.step(-1);
    expect(open()).toBe('r2');
  });

  it('the first answer of a project waits for its save', async () => {
    start({started: false});
    press('exclude');
    expect(open()).toBe('r1');
    expect(queue.snapshot().saving).toBe(true);
    expect(press('include')).toBe(false);
    await pass(300);
    expect(open()).toBe('r2');
    expect(server.reads).toHaveLength(1); // the choice is stored now

    press('include');
    expect(open()).toBe('r3');
    await pass(300);
    expect(server.log).toEqual(['r1:exclude', 'r2:include']);
  });

  it('409 confirm needed keeps the answer, and Retry stores it after the manager confirmed', async () => {
    start({started: false});
    server.failures = [{error: refusal('SCREENING_CONFIRM_NEEDED', 409, {affected: 12})}];
    press('exclude');
    await pass(300);
    expect(queue.snapshot()).toMatchObject({failed: {record: {id: 'r1'}, decision: 'exclude', retry: true}, open: {id: 'r1'}});
    void queue.retry();
    await pass(600);
    expect(server.log).toEqual(['r1:exclude']);
  });

  it('a colleague ten records ahead: their records are skipped without an answer', async () => {
    NAMES.slice(1, 11).forEach((id) => server.byOthers.add(id));
    for (let from = 1; from < 11; from += 3) {
      queue.snapshot().ahead.forEach(({id}) => queue.seen(server.read(id)));
    }
    press('exclude');
    expect(open()).toBe('r12');
    await pass(300);
    expect(server.log).toEqual(['r1:exclude']);
    expect(queue.snapshot().notice).toMatchObject({kind: 'saved'});
    expect(server.reads.length).toBeGreaterThan(0);
  });

  it('an open record that is gone is said once, and the next loads', () => {
    queue.seen(server.read('r1'));
    queue.shown();
    server.byOthers.add('r1');
    list();
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, notice: {kind: 'gone', record: {id: 'r1'}}});
    const {notice} = queue.snapshot();
    list();
    expect(queue.snapshot().notice).toBe(notice);
  });

  it('one that never showed is skipped without a word', () => {
    server.byOthers.add('r1');
    queue.seen(server.read('r1'));
    expect(queue.snapshot()).toMatchObject({open: {id: 'r2'}, notice: null});
  });

  it('a new list never replaces the open record', () => {
    queue.step(1);
    queue.step(1);
    list();
    expect(open()).toBe('r3');
  });
});

describe('reading the list again', () => {
  it('a refusal reads it at once', async () => {
    server.byOthers.add('r1');
    press('exclude');
    await pass(300);
    expect(server.reads).toEqual([Date.now()]);
  });

  it('steady answering reads it every 15 s', async () => {
    NAMES.push(...Array.from({length: 100}, (_, n) => `s${n}`));
    try {
      list();
      for (let n = 0; n < 80; n += 1) {
        press('exclude');
        await pass(400);
        // Each read lands, as the hook would let it.
        if (server.reads.length > 0 && server.reads.at(-1)! > Date.now() - 400) queue.mark(true);
      }
      expect(server.reads).toHaveLength(2);
      expect(server.reads[1] - server.reads[0]).toBeGreaterThanOrEqual(15_000);
      expect(server.reads[1] - server.reads[0]).toBeLessThan(16_000);
    } finally {
      NAMES.length = 12;
    }
  });

  it('reads it once when nothing was pending for 2 s, and on leaving', async () => {
    press('exclude');
    await pass(300 + 1900);
    expect(server.reads).toHaveLength(0);
    await pass(200);
    expect(server.reads).toHaveLength(1);
    queue.leave();
    expect(server.reads).toHaveLength(1); // nothing new to read

    press('exclude');
    await pass(400);
    queue.leave();
    expect(server.reads).toHaveLength(2);
    await pass(5000);
    expect(server.reads).toHaveLength(2);
  });
});
