import {describe, expect, it} from 'vitest';

import {protocolReadWith} from '@/test/helpers/protocolFixtures';
import {applyEdits, readValue, type Edits} from './fields';
import {adopt, editsIn, editsOutsideSearches, holdsDraftBack, isUnstarted, keep, newLedger, rebase, refuse, saveBody, settle} from './ledger';

const FUNDING = 'protocol_metadata.funding';

const at = (base: number, values: Record<string, string> = {}) =>
  protocolReadWith(values, {base_version: base, version: base});

describe('isUnstarted', () => {
  it.each([
    [true, false, true],
    [false, true, false],
    [undefined, true, true],
    [undefined, false, false],
    [null, true, true],
    [null, false, false],
  ])('is_unstarted %s with is_empty %s is %s', (is_unstarted, is_empty, expected) => {
    expect(isUnstarted(protocolReadWith({}, {is_unstarted, is_empty}))).toBe(expected);
  });
});

describe('editsOutsideSearches', () => {
  it.each<[string, Edits, boolean]>([
    ['no edit', {}, false],
    ['the strategy', {search_strategy: 'x'}, false],
    ['the databases', {'protocol_metadata.databases': ['PubMed']}, false],
    ['the title and the strategy', {review_title: 'x', search_strategy: 'x'}, true],
  ])('%s', (_name, edits, expected) => {
    expect(editsOutsideSearches(edits)).toBe(expected);
  });
});

describe('holdsDraftBack', () => {
  const free = newLedger(at(1));
  const clashing = refuse(free, [{key: 'search_strategy', current: 'theirs'}], '');
  it.each<[string, Edits, typeof free, boolean]>([
    ['no edit', {}, free, false],
    ['the strategy', {search_strategy: 'x'}, free, false],
    ['the title', {review_title: 'x'}, free, true],
    ['the strategy, in an open clash', {search_strategy: 'x'}, {...clashing, refused: null}, true],
    ['the strategy, kept over a refusal that was not sent again', {search_strategy: 'x'}, keep(clashing), true],
    ['a refusal with no edit left', {}, {...free, refused: {note: ''}}, false],
  ])('%s', (_name, edits, ledger, expected) => {
    expect(holdsDraftBack(edits, ledger)).toBe(expected);
  });
});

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

  it('a waiting clash survives a landing that did not send its key', () => {
    const theirs = at(5, {[FUNDING]: 'theirs'});
    // The read the form stands on already holds their text: only the clash says it was never answered.
    const waiting = {...newLedger(theirs), clashes: [{key: FUNDING, current: 'theirs'}]};
    const landed = settle(waiting, {[FUNDING]: 'mine'}, at(6, {[FUNDING]: 'theirs', review_title: 'by another'}), {});
    expect(landed.ledger.clashes).toEqual([{key: FUNDING, current: 'theirs'}]);
    expect(readValue(landed.values, FUNDING)).toBe('mine');
    const other = settle(waiting, {[FUNDING]: 'mine', review_title: 'New'}, at(6, {[FUNDING]: 'theirs'}), {review_title: 'New'});
    expect(other.ledger.clashes).toEqual([{key: FUNDING, current: 'theirs'}]);
    const moved = settle(waiting, {[FUNDING]: 'mine'}, at(7, {[FUNDING]: 'newer'}), {});
    expect(moved.ledger.clashes).toEqual([{key: FUNDING, current: 'newer'}]);
    // Nothing is left to choose once both say the same.
    const agreed = settle(waiting, {[FUNDING]: 'mine'}, at(7, {[FUNDING]: 'mine'}), {});
    expect(agreed.ledger.clashes).toEqual([]);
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

  it('a kept field survives a re-base without a new question while stored is what was kept over', () => {
    let ledger = newLedger(at(3, {[FUNDING]: 'old'}));
    ledger = keep(refuse(ledger, [{key: FUNDING, current: 'theirs'}], 'n'));
    const read = at(5, {[FUNDING]: 'theirs'});
    const {ledger: next, values} = rebase(ledger, {[FUNDING]: 'old'}, read);
    expect(next.clashes).toEqual([]);
    expect(readValue(values, FUNDING)).toBe('old');
    const moved = rebase(ledger, {[FUNDING]: 'old'}, at(6, {[FUNDING]: 'newer'}));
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

/** "Load latest" gives up the list a criterion was moved to: it must not end up in no list (B10). */
describe('a moved criterion whose new list is given up', () => {
  const POP = 'picots.population.inclusion';
  const OUT = 'picots.outcomes.inclusion';
  const lists = (base: number, values: Record<string, string[]>) =>
    protocolReadWith(values, {base_version: base, version: base});
  const read = lists(3, {[POP]: ['Adults', 'Stroke'], [OUT]: ['AUROC']});
  const theirs = ['AUROC', 'Calibration'];
  const loadLatest = (mine: Edits, latest = lists(4, {[POP]: ['Adults', 'Stroke'], [OUT]: theirs}), before = read) => {
    const waiting = {...newLedger(before), clashes: [{key: OUT, current: theirs}]};
    return rebase(waiting, mine, latest, {asked: mine});
  };
  const listed = (values: ReturnType<typeof loadLatest>['values'], key: typeof POP | typeof OUT | 'picots.population.exclusion' | 'picots.timing.inclusion') =>
    readValue(values, key);

  it('goes home to the list it came from', () => {
    const {values, ledger} = loadLatest({[POP]: ['Adults'], [OUT]: ['AUROC', 'Stroke']});
    expect(listed(values, POP)).toEqual(['Adults', 'Stroke']);
    expect(listed(values, OUT)).toEqual(theirs);
    expect(editsIn(values, ledger)).toEqual({});
  });

  it('leaves the other edits of the list it came from', () => {
    const {values, ledger} = loadLatest({[POP]: ['Adults', 'Aged 18'], [OUT]: ['AUROC', 'Stroke']});
    expect(listed(values, POP)).toEqual(['Adults', 'Stroke', 'Aged 18']);
    expect(editsIn(values, ledger)).toEqual({[POP]: ['Adults', 'Stroke', 'Aged 18']});
  });

  it('asks about that list still, when a colleague changed it too', () => {
    const latest = lists(4, {[POP]: ['Adults', 'Stroke', 'Men'], [OUT]: theirs});
    const {values, ledger} = loadLatest({[POP]: ['Adults', 'Women'], [OUT]: ['AUROC', 'Stroke']}, latest);
    expect(listed(values, POP)).toEqual(['Adults', 'Stroke', 'Women']);
    expect(ledger.clashes).toEqual([{key: POP, current: ['Adults', 'Stroke', 'Men']}]);
  });

  it('does not bring back what another list of that side still holds', () => {
    const {values} = loadLatest({[POP]: ['Adults'], [OUT]: ['AUROC', 'Stroke'], 'picots.timing.inclusion': ['Stroke']});
    expect(listed(values, POP)).toEqual(['Adults']);
  });

  it('does not cross sides', () => {
    const before = lists(3, {'picots.population.exclusion': ['Stroke'], [OUT]: ['AUROC']});
    const latest = lists(4, {'picots.population.exclusion': ['Stroke'], [OUT]: theirs});
    const {values} = loadLatest({'picots.population.exclusion': [], [OUT]: ['AUROC', 'Stroke']}, latest, before);
    expect(listed(values, 'picots.population.exclusion')).toEqual([]);
  });

  it('does not bring back a criterion nobody stores any more', () => {
    const latest = lists(4, {[POP]: ['Adults'], [OUT]: theirs});
    const {values} = loadLatest({[POP]: ['Adults', 'Aged 18'], [OUT]: ['AUROC', 'Stroke']}, latest);
    expect(listed(values, POP)).toEqual(['Adults', 'Aged 18']);
  });

  it('asks nothing when putting it back makes the list the stored one', () => {
    // The colleague added to the source what I added there: with the criterion home, both say the same.
    const stored = ['Adults', 'Stroke', 'Aged 18'];
    const latest = lists(4, {[POP]: stored, [OUT]: theirs});
    const {values, ledger} = loadLatest({[POP]: ['Adults', 'Aged 18'], [OUT]: ['AUROC', 'Stroke']}, latest);
    expect(listed(values, POP)).toEqual(stored);
    expect(ledger.clashes).toEqual([]);
    expect(editsIn(values, ledger)).toEqual({});
  });

  // Moved back to where the old read has it, a criterion is no edit: the newer read replaces that list too.
  it('keeps a criterion moved back to a list a colleague had taken it from', () => {
    const TIM = 'picots.timing.inclusion';
    const before = lists(3, {[OUT]: ['Stroke']});
    const latest = lists(4, {[TIM]: ['Stroke']});
    const ledger = {...newLedger(before), kept: [{key: TIM, current: ['Stroke']}]};
    const {values} = rebase(ledger, {[TIM]: ['Onset']}, latest);
    expect(readValue(values, TIM)).toEqual(['Onset', 'Stroke']);
    expect(readValue(values, OUT)).toEqual([]);
  });
});
