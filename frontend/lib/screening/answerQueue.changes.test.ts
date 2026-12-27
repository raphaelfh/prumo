/** A change and a ruling: they run alone, and what becomes of one that was not stored. */
import {beforeEach, describe, expect, it} from 'vitest';

import {answerErrorMessage} from '@/lib/screening/errors';
import {
  offline,
  open,
  pass,
  press,
  queue,
  ref,
  refusal,
  server,
  setUpAnswerServer,
} from '@/test/helpers/answerQueueServer';

setUpAnswerServer();

describe('a change and a ruling', () => {
  beforeEach(async () => {
    press('exclude');
    await pass(400);
  });

  it('a change runs alone and waits for its save', async () => {
    press('include');
    const changed = queue.change(ref('r1'), {decision: 'maybe'});
    expect(press('include')).toBe(false);
    await pass(600);
    await expect(changed).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:include', 'r1:maybe']);
    expect(server.mostAtOnce).toBe(1);
    expect(open()).toBe('r3');
    expect(queue.snapshot().undoable).toMatchObject({assignment_id: 'r1'});
  });

  it('a change that fails is kept, holds the queue, and Retry stores it once', async () => {
    server.failures = [{error: offline(), stored: true}];
    const changed = queue.change(ref('r1'), {decision: 'maybe'});
    await pass(300);
    await expect(changed).resolves.toBe(false);
    expect(queue.snapshot()).toMatchObject({failed: {kind: 'change', record: {id: 'r1'}}, open: {id: 'r2'}, unsaved: true});
    expect(press('include')).toBe(false);
    await expect(queue.change(ref('r5'), {decision: 'include'})).resolves.toBe(false);
    const retried = queue.retry();
    await pass(300);
    await expect(retried).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r1:maybe']);
  });

  it('a ruling sends the ids it was made on, and a lost response is not sent twice', async () => {
    server.failures = [{error: offline(), stored: true}];
    void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2']});
    await pass(300);
    expect(server.settled.get('r1')).toEqual({decision: 'include', ruled_on_decision_ids: ['d1', 'd2']});
    void queue.retry();
    await pass(300);
    expect(server.log).toEqual(['r1:exclude', 'r1:ruled include']);
    expect(queue.snapshot()).toMatchObject({failed: null, undoable: null});
  });

  it('a Retry of a ruling a colleague made meanwhile is not taken as mine: it says so, and what became of the note', async () => {
    server.failures = [{error: offline()}, {error: offline()}];
    void queue.rule(ref('r1'), {decision: 'include', note: 'We talked', ruledOn: ['d1', 'd2']});
    await pass(300);
    server.settled.set('r1', {decision: 'include', ruled_on_decision_ids: ['d1', 'd2']});
    server.settledByColleague.add('r1');
    const retried = queue.retry();
    await pass(300);
    await expect(retried).resolves.toBe(false);
    expect(server.requests.slice(1)).toEqual(['rule r1', 'check r1']);
    const {failed, unsaved, notice} = queue.snapshot();
    expect({failed, unsaved}).toEqual({failed: null, unsaved: false});
    expect(notice).toMatchObject({kind: 'refused', record: {id: 'r1'}});
    expect(answerErrorMessage(notice && 'error' in notice && notice.error)).toBe(
      'A colleague settled this record the same way. Your note was not stored.',
    );
  });

  describe('a colleague settles the record differently meanwhile', () => {
    const wording = () => {
      const {failed} = queue.snapshot();
      return failed && answerErrorMessage(failed.error);
    };
    beforeEach(() => {
      server.canResolve = true;
    });

    it.each(['the first try', 'Retry'])('%s does not override it: it says how, and the choice stays', async (sent) => {
      if (sent === 'Retry') server.failures = [{error: offline()}];
      queue.keepNote('r1', 'We talked');
      void queue.rule(ref('r1'), {decision: 'include', note: 'We talked', ruledOn: ['d1', 'd2'], seen: null});
      server.colleagueRules('r1', 'exclude');
      await pass(600);
      if (sent === 'Retry') {
        void queue.retry();
        await pass(900);
      }
      expect(server.log).toEqual(['r1:exclude']);
      expect(queue.snapshot()).toMatchObject({
        failed: {kind: 'ruling', decision: 'include', retry: false},
        notes: {r1: 'We talked'},
        unsaved: true,
      });
      expect(wording()).toBe('A colleague settled this record as Exclude meanwhile.');

      // With their ruling in view, mine is given again.
      const again = queue.rule(ref('r1'), {decision: 'include', note: 'We talked', ruledOn: ['d1', 'd2'], seen: 'theirs1'});
      await pass(600);
      await expect(again).resolves.toBe(true);
      expect(server.log).toEqual(['r1:exclude', 'r1:ruled include']);
    });

    it('…or the same way, before the first try arrives: it is theirs', async () => {
      void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2'], seen: null});
      server.colleagueRules('r1', 'include');
      await pass(600);
      const {failed, notice} = queue.snapshot();
      expect(failed).toBeNull();
      expect(notice).toMatchObject({kind: 'refused'});
      expect(answerErrorMessage(notice && 'error' in notice && notice.error)).toBe(
        'A colleague settled this record the same way.',
      );
    });

    it('a ruling given again over one of theirs that was seen is not taken as theirs', async () => {
      server.colleagueRules('r1', 'include');
      server.failures = [{error: offline()}];
      void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2'], seen: 'theirs1'});
      await pass(300);
      const retried = queue.retry();
      await pass(600);
      await expect(retried).resolves.toBe(true);
      expect(server.log).toEqual(['r1:exclude', 'r1:ruled include']);
    });

    it('another choice after a ruling of mine that did arrive replaces it', async () => {
      server.failures = [{error: offline(), stored: true}];
      void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2'], seen: null});
      await pass(300);
      const other = queue.rule(ref('r1'), {decision: 'exclude', ruledOn: ['d1', 'd2'], seen: null});
      await pass(600);
      await expect(other).resolves.toBe(true);
      expect(server.log).toEqual(['r1:exclude', 'r1:ruled include', 'r1:ruled exclude']);
    });
  });

  it('Keep after a ruling that failed drops it: what stood still stands, whoever settled it', async () => {
    server.settled.set('r1', {decision: 'include', ruled_on_decision_ids: ['d1', 'd2']});
    server.settledByColleague.add('r1');
    server.failures = [{error: offline()}];
    void queue.rule(ref('r1'), {decision: 'exclude', ruledOn: ['d1', 'd2']});
    await pass(300);
    const kept = queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2'], keeps: true});
    await pass(300);
    await expect(kept).resolves.toBe(true);
    expect(server.requests.slice(1)).toEqual(['rule r1', 'check r1']);
    expect(queue.snapshot()).toMatchObject({failed: null, unsaved: false});
  });

  it('a record opened from a list takes an answer, also the one its queue is on', async () => {
    queue.seen(server.read('r2'));
    const answered = queue.change(ref('r2'), {decision: 'include'});
    await pass(300);
    await expect(answered).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:include']);
    // It went because it was answered, which is what is said.
    expect(queue.snapshot()).toMatchObject({open: {id: 'r3'}, notice: {kind: 'saved', record: {id: 'r2'}}});
  });

  it('…given on a suggestion that changed, it is given again', async () => {
    server.failures = [{error: refusal('SCREENING_AI_SUGGESTION_STALE')}];
    void queue.change(ref('r3'), {decision: 'include'});
    await pass(600);
    expect(queue.snapshot().failed).toMatchObject({kind: 'change', record: {id: 'r3'}, retry: false});
  });

  it('…on a record that takes no answer any more, says only that the record changed', async () => {
    server.failures = [{error: refusal('SCREENING_AI_SUGGESTION_STALE')}];
    void queue.change(ref('r3'), {decision: 'include'});
    server.byOthers.add('r3');
    await pass(600);
    const {failed, notice} = queue.snapshot();
    expect(failed).toBeNull();
    expect(notice).toMatchObject({kind: 'refused', record: {id: 'r3'}});
    expect(answerErrorMessage(notice && 'error' in notice && notice.error)).toBe(
      'This record changed, so it was read again.',
    );
  });

  it('…and takes the place of an answer of the queue that failed on it', async () => {
    server.failures = [{error: offline()}];
    press('include');
    await pass(300);
    const answered = queue.change(ref('r2'), {decision: 'maybe'});
    await pass(600);
    await expect(answered).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:maybe']);
    expect(queue.snapshot()).toMatchObject({failed: null, open: {id: 'r3'}});
  });

  it('Keep after a change that never arrived leaves Undo on the last answer', async () => {
    press('include');
    await pass(400);
    expect(queue.snapshot().undoable).toMatchObject({assignment_id: 'r2'});
    server.failures = [{error: offline()}];
    void queue.change(ref('r1'), {decision: 'maybe'});
    await pass(300);
    const kept = queue.change(ref('r1'), {decision: 'exclude', keeps: true});
    await pass(300);
    await expect(kept).resolves.toBe(true);
    expect(server.log).toEqual(['r1:exclude', 'r2:include']);
    expect(queue.snapshot().undoable).toEqual(server.undoable());
  });

  it('a ruling on its way is not named as what Undo takes back', async () => {
    void queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1', 'd2']});
    expect(queue.snapshot()).toMatchObject({saving: true, given: null});
    await pass(300);
  });

  it('a note written after a ruling without an answer is stored, also when that ruling did arrive', async () => {
    server.failures = [{error: offline(), stored: true}];
    queue.keepNote('r1', 'We talked');
    void queue.rule(ref('r1'), {decision: 'include', note: 'We talked', ruledOn: ['d1', 'd2']});
    await pass(300);
    queue.keepNote('r1', 'We talked twice');
    void queue.retry();
    await pass(600);
    expect(server.settled.get('r1')).toMatchObject({decision: 'include', rationale: 'We talked twice'});
    expect(queue.snapshot()).toMatchObject({failed: null, notes: {}});
  });

  it('a ruling on answers that changed is dropped when the record takes none any more', async () => {
    server.failures = [{error: refusal('SCREENING_STALE_DECISIONS')}];
    const ruled = queue.rule(ref('r1'), {decision: 'include', ruledOn: ['d1']});
    await pass(600);
    await expect(ruled).resolves.toBe(false);
    expect(server.requests.slice(1)).toEqual(['rule r1', 'check r1']);
    expect(queue.snapshot()).toMatchObject({failed: null, notice: {kind: 'refused', record: {id: 'r1'}}});
  });
});
