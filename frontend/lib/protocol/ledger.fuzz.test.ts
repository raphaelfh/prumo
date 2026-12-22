import {describe, expect, it} from 'vitest';

import {protocolReadWith} from '@/test/helpers/protocolFixtures';

import {applyEdits, readValue, sameValue, type Edits, type FieldValue, type ProtocolFieldKey, type ProtocolRead} from './fields';
import {adopt, editsIn, keep, newLedger, rebase, refuse, saveBody, settle, type Ledger} from './ledger';

/**
 * The ledger against a port of the server's merge, for every kind of field, under random sequences
 * of typing, colleagues' saves, saves, refusals, Keep mine, Load latest, restore, discard and
 * background reads. One operation at a time, as in the hook. A failing seed is printed.
 *
 * It asserts the rule above all: no value of a colleague is overwritten unseen, no text of mine
 * disappears unless I chose theirs (Load latest, discard), and my own text never comes back as a clash.
 */
const KEYS = [
  'review_title', // plain text
  'protocol_metadata.funding', // plain text
  'picots.population.description', // slot description: stripped by the server
  'review_keywords', // list: items stripped, blanks dropped
  'picots_enabled', // switch
] as const satisfies readonly ProtocolFieldKey[];
type Flat = Record<string, FieldValue>;

const VALUES: Record<(typeof KEYS)[number], FieldValue[]> = {
  review_title: ['', 'a', 'b', 'a '],
  'protocol_metadata.funding': ['', 'a', 'b'],
  'picots.population.description': ['', 'a', 'a ', 'ab', 'b'],
  review_keywords: [[], ['a'], ['a', ' '], ['a', 'b']],
  picots_enabled: [true, false],
};
const STEPS = 40;
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 1200);

/** `canonical_value` of the backend. */
const canon = (key: string, value: FieldValue): FieldValue => {
  if (Array.isArray(value)) return value.map((item) => item.trim()).filter(Boolean);
  if (typeof value === 'string' && key.endsWith('.description')) return value.trim();
  return value;
};
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const at = (tree: unknown, key: string): unknown =>
  key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);

function random(seed: number) {
  let state = seed;
  return () => (state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}

type Flight =
  | {kind: 'save'; sent: Edits; body: ReturnType<typeof saveBody>; result?: {read?: ProtocolRead; clashes?: {key: string; current: FieldValue}[]}}
  | {kind: 'restore'; asked: Edits; base: number; result?: {read?: ProtocolRead; stale?: true}}
  | {kind: 'load'; asked: Edits; waiting: string[]; result?: {read: ProtocolRead}};

function run(seed: number): {bad: string[]; log: string[]} {
  const rand = random(seed);
  const pick = <T,>(items: readonly T[]): T => items[Math.floor(rand() * items.length)];
  const bad: string[] = [];
  const log: string[] = [];

  let live: Flat = {review_title: 'a', 'protocol_metadata.funding': 'a', 'picots.population.description': 'a', review_keywords: ['a'], picots_enabled: true};
  let latest = 3;
  const snapshots = new Map<number, Flat>([[3, structuredClone(live)]]);
  const read = (): ProtocolRead => protocolReadWith(structuredClone(live), {base_version: latest, version: latest});
  const cut = (values: Flat) => {
    live = {...live, ...values};
    latest += 1;
    snapshots.set(latest, structuredClone(live));
  };

  let ledger: Ledger = newLedger(read());
  let form = structuredClone(ledger.read.document);
  let cache: ProtocolRead = ledger.read;
  let flight = null as Flight | null;
  const typed: Flat = {};
  const shown: Record<string, FieldValue[]> = Object.fromEntries(KEYS.map((key) => [key, [live[key]]]));

  const edits = (sent?: Edits) => editsIn(form, ledger, sent);
  /** What the user is shown: a read's value only when the form displays it, and a clash's stored value. */
  const see = () => {
    for (const key of KEYS) shown[key].push(readValue(form, key));
    for (const clash of ledger.clashes) shown[clash.key]?.push(clash.current);
  };
  const adoptNewest = () => {
    if (flight) return;
    const next = adopt(ledger, cache, edits());
    if (next === ledger) return;
    const typedBefore = {...typed};
    ledger = next;
    form = structuredClone(next.read.document);
    see();
    for (const key of Object.keys(typedBefore)) {
      if (!sameValue(readValue(form, key as ProtocolFieldKey), typedBefore[key], key as ProtocolFieldKey)) {
        bad.push(`adopt: typed ${key}=${JSON.stringify(typedBefore[key])} was replaced by ${JSON.stringify(readValue(form, key as ProtocolFieldKey))}`);
      }
    }
    for (const key of Object.keys(typed)) delete typed[key];
  };
  const check = (why: string) => {
    for (const key of Object.keys(typed)) {
      if (!sameValue(readValue(form, key as ProtocolFieldKey), typed[key], key as ProtocolFieldKey)) {
        bad.push(`${why}: typed ${key}=${JSON.stringify(typed[key])} is now ${JSON.stringify(readValue(form, key as ProtocolFieldKey))}`);
        delete typed[key];
      }
    }
  };
  const chosen = () => ledger.kept.map((entry) => entry.key as ProtocolFieldKey);
  /** Keep mine / Save: the hook's `transmit`. */
  const transmit = () => {
    let sent = edits();
    if (ledger.clashes.length > 0 || Object.keys(sent).length === 0) return;
    const needsNewBase = chosen().some((key) => key in sent && sameValue(sent[key] as FieldValue, readValue(ledger.read.document, key), key));
    if (needsNewBase) {
      const fresh = read();
      cache = fresh;
      const rebased = rebase(ledger, edits(), fresh);
      ledger = rebased.ledger;
      form = rebased.values;
      see();
      check('re-base before save');
      if (ledger.clashes.length > 0) return;
      sent = edits();
    }
    for (const key of Object.keys(sent)) shown[key]?.push(sent[key as ProtocolFieldKey] as FieldValue); // my own text
    flight = {kind: 'save', sent: structuredClone(sent), body: structuredClone(saveBody(ledger, sent, 'n'))};
  };

  for (let step = 0; step < STEPS; step += 1) {
    const op = pick(['type', 'type', 'type', 'coll', 'save', 'server', 'server', 'answer', 'answer', 'keep', 'load', 'get', 'restore', 'discard']);
    if (op === 'type') {
      const key = pick(KEYS);
      const value = pick(VALUES[key]);
      if (sameValue(value, readValue(form, key), key)) continue; // nothing was typed
      form = applyEdits(form, {[key]: value} as Edits);
      typed[key] = value;
      log.push(`type ${key}=${JSON.stringify(value)}`);
    } else if (op === 'coll') {
      const key = pick(KEYS);
      const value = canon(key, pick(VALUES[key]));
      if (!same(value, live[key])) {
        cut({[key]: value});
        log.push(`coll ${key}:=${JSON.stringify(value)}`);
      }
    } else if (op === 'save' && !flight) {
      log.push('save');
      transmit();
    } else if (op === 'keep' && !flight && ledger.clashes.length > 0) {
      log.push('keep');
      const refused = ledger.refused;
      ledger = keep(ledger);
      if (refused) transmit();
    } else if (op === 'load' && !flight) {
      log.push('load');
      flight = {kind: 'load', asked: structuredClone(edits()), waiting: ledger.clashes.map((clash) => clash.key)};
      for (const clash of ledger.clashes) delete typed[clash.key];
    } else if (op === 'restore' && !flight && Object.keys(edits()).length === 0) {
      log.push('restore');
      flight = {kind: 'restore', asked: {}, base: ledger.read.base_version};
    } else if (op === 'discard' && !flight) {
      log.push('discard');
      ledger = {...ledger, clashes: [], kept: [], refused: null};
      ledger = adopt(ledger, cache, {});
      form = structuredClone(ledger.read.document);
      see();
      for (const key of Object.keys(typed)) delete typed[key];
    } else if (op === 'get') {
      const fresh = read();
      if (fresh.base_version >= cache.base_version) cache = fresh;
      log.push('get');
      adoptNewest();
    } else if (op === 'server' && flight && !flight.result) {
      if (flight.kind === 'load') flight.result = {read: read()};
      else if (flight.kind === 'restore') {
        if (flight.base !== latest) flight.result = {stale: true};
        else {
          if (!same(snapshots.get(3), live)) cut(structuredClone(snapshots.get(3) as Flat));
          flight.result = {read: read()};
        }
      } else {
        const base = snapshots.get(flight.body.base_version) as Flat;
        const kept = Object.fromEntries((flight.body.keep ?? []).map((entry) => [entry.key, canon(entry.key, entry.current)]));
        const writes: Flat = {};
        const clashes: {key: string; current: FieldValue}[] = [];
        for (const key of KEYS) {
          const raw = at(flight.body.fields, key) as FieldValue | undefined;
          if (raw === undefined) continue;
          const value = canon(key, raw);
          if (same(value, base[key]) || same(value, live[key])) continue;
          if (same(live[key], base[key]) || (key in kept && same(kept[key], live[key]))) {
            writes[key] = value;
            if (!shown[key].some((seen) => sameValue(seen, live[key], key))) {
              bad.push(`overwrote ${key}=${JSON.stringify(live[key])} never shown`);
            }
          } else clashes.push({key, current: live[key]});
        }
        if (clashes.length > 0) flight.result = {clashes};
        else {
          if (Object.keys(writes).length > 0) cut(writes);
          flight.result = {read: read()};
        }
      }
      log.push(`server ${flight.kind}`);
    } else if (op === 'answer' && flight?.result) {
      const done = flight;
      flight = null;
      log.push(`answer ${done.kind}`);
      const result = done.result as {read?: ProtocolRead; clashes?: {key: string; current: FieldValue}[]; stale?: true};
      if (done.kind === 'save' && result.clashes) {
        ledger = refuse(ledger, result.clashes as never, 'n');
        see();
      } else if (result.read) {
        if (result.read.base_version >= ledger.read.base_version) {
          cache = result.read;
          if (done.kind === 'load') {
            // Text typed back to exactly what was asked about cannot be told from not typing: theirs is taken.
            for (const key of done.waiting) {
              if (key in typed && sameValue(typed[key], done.asked[key as ProtocolFieldKey] as FieldValue, key as ProtocolFieldKey)) delete typed[key];
            }
          }
          const settled =
            done.kind === 'load'
              ? rebase(ledger, edits(), result.read, {asked: done.asked})
              : settle(ledger, edits(done.kind === 'save' ? done.sent : {}), result.read, done.kind === 'save' ? done.sent : {});
          if (done.kind === 'save') {
            for (const clash of settled.ledger.clashes) {
              if (clash.key in done.sent && sameValue(done.sent[clash.key as ProtocolFieldKey] as FieldValue, clash.current, clash.key as ProtocolFieldKey)) {
                bad.push(`false clash on my own text ${clash.key}`);
              }
            }
          }
          ledger = settled.ledger;
          form = settled.values;
          see();
          check(done.kind);
        }
      } else {
        const fresh = read();
        cache = fresh;
        const settled = rebase(ledger, edits(), fresh, {asked: (done as {asked: Edits}).asked});
        ledger = settled.ledger;
        form = settled.values;
        see();
        check('stale restore');
      }
      adoptNewest();
    }
    // An edit put back to the stored text is withdrawn, unless a choice or a save in flight holds it.
    {
      for (const key of Object.keys(typed)) {
        const inFlight = flight?.kind === 'save' && key in flight.sent;
        const held = inFlight || [...ledger.clashes, ...ledger.kept].some((entry) => entry.key === key);
        if (!held && sameValue(typed[key], readValue(ledger.read.document, key as ProtocolFieldKey), key as ProtocolFieldKey)) delete typed[key];
      }
      adoptNewest();
    }
  }
  return {bad, log};
}

describe('ledger against the server merge, all field kinds', () => {
  it(`keeps every colleague's value shown, every typed text, and raises no false clash (${SEEDS} seeds)`, () => {
    const failures: string[] = [];
    for (let seed = 1; seed <= SEEDS; seed += 1) {
      const {bad, log} = run(seed);
      if (bad.length > 0) failures.push(`seed ${seed}: ${bad[0]}\n  ${log.join(' | ')}`);
      if (failures.length >= 3) break;
    }
    expect(failures).toEqual([]);
  });
});
