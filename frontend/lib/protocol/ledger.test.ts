import {describe, expect, it} from 'vitest';

import {protocolReadWith} from '@/test/helpers/protocolFixtures';
import {applyEdits, readValue, type Edits} from './fields';
import {adopt, editsIn, keep, newLedger, rebase, refuse, saveBody, settle} from './ledger';

const FUNDING = 'protocol_metadata.funding';

const at = (base: number, values: Record<string, string> = {}) =>
  protocolReadWith(values, {base_version: base, version: base});

describe('ledger', () => {
  it('after a save, a field someone else changed meanwhile becomes a clash', () => {
    const ledger = newLedger(at(3, {[FUNDING]: 'old'}));
    const read = at(5, {[FUNDING]: 'theirs', review_title: 'New'});
    const edits: Edits = {review_title: 'New', [FUNDING]: 'mine'};
    const {ledger: next, values} = settle(ledger, edits, read, {review_title: 'New'});
    expect(next.clashes).toEqual([{key: FUNDING, current: 'theirs'}]);
    expect(readValue(values, FUNDING)).toBe('mine');
    expect(next.read).toBe(read);
  });

  it('after Load latest, another field someone changed becomes a clash too', () => {
    const ledger = {
      ...newLedger(at(3, {[FUNDING]: 'old', review_title: 'old title'})),
      clashes: [{key: 'review_title', current: 'theirs title'}],
    };
    const read = at(5, {[FUNDING]: 'theirs', review_title: 'theirs title'});
    const {ledger: next, values} = rebase(ledger, {review_title: 'mine title', [FUNDING]: 'mine'}, read);
    expect(readValue(values, 'review_title')).toBe('theirs title');
    expect(readValue(values, FUNDING)).toBe('mine');
    expect(next.clashes).toEqual([{key: FUNDING, current: 'theirs'}]);
    expect(next.refused).toBeNull();
  });

  it('text typed over a value still stored survives without a question, in both paths', () => {
    const ledger = newLedger(at(3, {[FUNDING]: 'old'}));
    const read = at(5, {[FUNDING]: 'old', review_title: 'by someone else'});
    const afterSave = settle(ledger, {[FUNDING]: 'mine'}, read, {});
    const afterLoad = rebase(ledger, {[FUNDING]: 'mine'}, read);
    for (const {ledger: next, values} of [afterSave, afterLoad]) {
      expect(next.clashes).toEqual([]);
      expect(readValue(values, FUNDING)).toBe('mine');
      expect(readValue(values, 'review_title')).toBe('by someone else');
    }
  });

  it('text typed during the save of the same field is measured from what was sent', () => {
    const ledger = newLedger(at(3, {[FUNDING]: 'old'}));
    const read = at(4, {[FUNDING]: 'a'});
    const {ledger: next, values} = settle(ledger, {[FUNDING]: 'ab'}, read, {[FUNDING]: 'a'});
    expect(next.clashes).toEqual([]);
    expect(readValue(values, FUNDING)).toBe('ab');
  });

  it('an edit equal to the new stored value is no edit any more', () => {
    const ledger = newLedger(at(3, {[FUNDING]: 'old'}));
    const {values} = settle(ledger, {[FUNDING]: 'same'}, at(4, {[FUNDING]: 'same'}), {});
    expect(readValue(values, FUNDING)).toBe('same');
  });

  it('does not ask again about a choice already made', () => {
    let ledger = newLedger(at(3, {[FUNDING]: 'old', review_title: 'old'}));
    ledger = refuse(ledger, [{key: FUNDING, current: 'theirs'}], 'why');
    ledger = keep(ledger);
    expect(ledger.kept).toEqual([{key: FUNDING, current: 'theirs'}]);
    ledger = refuse(ledger, [{key: 'review_title', current: 'T2'}], 'why');
    expect(ledger.kept).toEqual([{key: FUNDING, current: 'theirs'}]);
    const read = at(5, {[FUNDING]: 'theirs', review_title: 'T2'});
    const {ledger: next, values} = rebase(ledger, {[FUNDING]: 'mine', review_title: 'mine'}, read);
    expect(next.clashes).toEqual([]);
    expect(readValue(values, FUNDING)).toBe('mine');
    expect(readValue(values, 'review_title')).toBe('T2');
    expect(next.kept).toEqual([]);
  });

  it('a second refusal of a kept key asks again with the newer value', () => {
    let ledger = refuse(newLedger(at(3)), [{key: FUNDING, current: 'one'}], 'n');
    ledger = keep(ledger);
    ledger = refuse(ledger, [{key: FUNDING, current: 'two'}], 'n');
    expect(ledger.kept).toEqual([]);
    expect(keep(ledger).kept).toEqual([{key: FUNDING, current: 'two'}]);
  });

  it('an older read never replaces a newer one', () => {
    const ledger = newLedger(at(4));
    expect(adopt(ledger, at(3), {})).toBe(ledger);
    expect(adopt(ledger, at(5), {review_title: 'typed'})).toBe(ledger);
    expect(adopt(ledger, at(5), {}).read.base_version).toBe(5);
    expect(adopt(ledger, at(4), {}).read.base_version).toBe(4);
  });

  it('sends the original base after a refusal and the new base after a re-base', () => {
    let ledger = newLedger(at(3, {[FUNDING]: 'old'}));
    ledger = keep(refuse(ledger, [{key: FUNDING, current: 'theirs'}], 'why'));
    const body = saveBody(ledger, {[FUNDING]: 'mine'}, 'why');
    expect(body).toEqual({
      base_version: 3,
      fields: {protocol_metadata: {funding: 'mine'}},
      note: 'why',
      keep: [{key: FUNDING, current: 'theirs'}],
    });
    const {ledger: next} = rebase(ledger, {[FUNDING]: 'mine'}, at(5, {[FUNDING]: 'theirs'}));
    expect(saveBody(next, {[FUNDING]: 'mine'}, ' ')).toMatchObject({base_version: 5, keep: [], note: null});
  });

  it('keeping the old text over theirs is still sent', () => {
    const ledger = newLedger(at(3, {[FUNDING]: 'old'}));
    const read = at(5, {[FUNDING]: 'theirs'});
    const {ledger: next, values} = settle(ledger, {[FUNDING]: 'old'}, read, {});
    expect(next.clashes).toEqual([{key: FUNDING, current: 'theirs'}]);
    const answered = keep(next);
    const body = saveBody(answered, {[FUNDING]: readValue(values, FUNDING)}, '');
    expect(body.base_version).toBe(5);
    expect(body.fields).toEqual({protocol_metadata: {funding: 'old'}});
    expect(body.keep).toEqual([{key: FUNDING, current: 'theirs'}]);
  });

  // ---- fix round 1 ----

  it('a sent field put back to its old value while the save was in flight is an edit', () => {
    const ledger = newLedger(at(3, {[FUNDING]: 'old'}));
    const form = applyEdits(ledger.read.document, {[FUNDING]: 'old'}); // typed 'a', sent, then undone
    const sent: Edits = {[FUNDING]: 'a'};
    expect(editsIn(form, ledger)).toEqual({}); // nothing in flight: an undo is no edit
    const edits = editsIn(form, ledger, sent);
    expect(edits).toEqual({[FUNDING]: 'old'});
    const {ledger: next, values} = settle(ledger, edits, at(4, {[FUNDING]: 'a'}), sent);
    expect(next.clashes).toEqual([]);
    expect(readValue(values, FUNDING)).toBe('old');
  });

  it('a field in a clash or kept is an edit whatever its value', () => {
    const base = newLedger(at(3, {[FUNDING]: 'old'}));
    const form = applyEdits(base.read.document, {});
    const refused = refuse(base, [{key: FUNDING, current: 'theirs'}], 'n');
    expect(editsIn(form, refused)).toEqual({[FUNDING]: 'old'});
    expect(editsIn(form, keep(refused))).toEqual({[FUNDING]: 'old'});
    expect(adopt(refused, at(4), editsIn(form, refused))).toBe(refused);
  });

  it('text typed in the clashed field after the click survives and is asked about again', () => {
    const ledger = {...newLedger(at(3, {[FUNDING]: 'old'})), clashes: [{key: FUNDING, current: 'theirs'}]};
    const asked: Edits = {[FUNDING]: 'mine'};
    const read = at(5, {[FUNDING]: 'theirs'});
    const untouched = rebase(ledger, {[FUNDING]: 'mine'}, read, {asked});
    expect(untouched.ledger.clashes).toEqual([]);
    expect(readValue(untouched.values, FUNDING)).toBe('theirs');
    const typed = rebase(ledger, {[FUNDING]: 'mine, and more'}, read, {asked});
    expect(typed.ledger.clashes).toEqual([{key: FUNDING, current: 'theirs'}]);
    expect(readValue(typed.values, FUNDING)).toBe('mine, and more');
  });

  it('a kept field named in `mine` survives a re-base without a new question while stored is what was kept over', () => {
    let ledger = newLedger(at(3, {[FUNDING]: 'old'}));
    ledger = keep(refuse(ledger, [{key: FUNDING, current: 'theirs'}], 'n'));
    const read = at(5, {[FUNDING]: 'theirs'});
    const {ledger: next, values} = rebase(ledger, {[FUNDING]: 'old'}, read, {mine: [FUNDING]});
    expect(next.clashes).toEqual([]);
    expect(readValue(values, FUNDING)).toBe('old');
    const moved = rebase(ledger, {[FUNDING]: 'old'}, at(6, {[FUNDING]: 'newer'}), {mine: [FUNDING]});
    expect(moved.ledger.clashes).toEqual([{key: FUNDING, current: 'newer'}]);
  });

  it('a slot description is the same stripped, as the server stores it', () => {
    const key = 'picots.population.description';
    const ledger = newLedger(at(3));
    const read = at(4, {[key]: 'a'});
    const {ledger: next} = settle(ledger, {[key]: 'a '}, read, {[key]: 'a '});
    expect(next.clashes).toEqual([]);
    const typedOn = settle(ledger, {[key]: 'a  '}, read, {[key]: 'a '});
    expect(typedOn.ledger.clashes).toEqual([]);
  });

  it('an equal read in the same base is the same ledger', () => {
    const ledger = newLedger(at(4, {[FUNDING]: 'x'}));
    expect(adopt(ledger, at(4, {[FUNDING]: 'x'}), {})).toBe(ledger);
    expect(adopt(ledger, at(4, {[FUNDING]: 'y'}), {})).not.toBe(ledger);
  });
});
