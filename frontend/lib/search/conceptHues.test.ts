import {describe, expect, it} from 'vitest';

import {assignHues, NO_HUES, type ConceptHues, type Hue} from '@/lib/search/conceptHues';
import type {Concept} from '@/lib/search/strategyDocument';

type Seen = Pick<Concept, 'id' | 'element'>;

const custom = (id: string): Seen => ({id, element: null});
const of = (id: string, element: Concept['element']): Seen => ({id, element});

const POPULATION = of('p', 'population');
const PICO = [POPULATION, of('i', 'index_models'), of('c', 'comparator_models'), of('o', 'outcomes')];

/** The hues after each of the documents was seen in turn, all of one `revision`. */
const after = (...documents: Seen[][]) => documents.reduce((known, concepts) => assignHues(known, 0, concepts), NO_HUES);
const huesOf = (known: ConceptHues, concepts: Seen[]) => concepts.map(({id}) => known.of.get(id));

describe('assignHues', () => {
  it('a PICO concept has its own hue even after a custom one', () => {
    const concepts = [custom('a'), of('b', 'population'), of('c', 'index_models')];
    expect(huesOf(after(concepts), concepts)).toEqual(['outcomes', 'population', 'index']);
  });

  it('the others take free hues in document order', () => {
    const concepts = [of('t', 'timing'), of('o', 'outcomes'), of('s', 'setting_and_intended_use')];
    expect(huesOf(after(concepts), concepts)).toEqual(['comparator', 'outcomes', 'index']);
  });

  it('the fifth concept is neutral', () => {
    const withCustom = [...PICO, custom('x')];
    expect(huesOf(after(withCustom), withCustom)).toEqual(['population', 'index', 'comparator', 'outcomes', null]);
    const customs = ['a', 'b', 'c', 'd', 'e'].map(custom);
    expect(huesOf(after(customs), customs)).toEqual(['outcomes', 'comparator', 'index', 'population', null]);
  });

  it('removal, undo, reorder and rename keep hues', () => {
    const all = [...PICO, custom('x')];
    const first: (Hue | null | undefined)[] = ['population', 'index', 'comparator', 'outcomes', null];
    let known = after(all);
    // Removed, brought back, in another order, and the same ones in new objects, as a rename leaves them.
    for (const concepts of [all.slice(1), all, [...all].reverse(), all.map((concept) => ({...concept}))]) {
      known = assignHues(known, 0, concepts);
      expect(huesOf(known, all)).toEqual(first);
    }
  });

  it('a hue of a removed concept is not given to a custom one', () => {
    const known = after([custom('a'), custom('b')], [custom('b')], [custom('b'), custom('d')]);
    expect(huesOf(known, [custom('a'), custom('b'), custom('d')])).toEqual(['outcomes', 'comparator', 'index']);
  });

  it('remove the last, add, Undo', () => {
    const added = after([custom('a')], [], [custom('d')]);
    expect(added.of.get('d')).toBe('comparator');
    const undone = assignHues(added, 0, [custom('a'), custom('d')]);
    expect(huesOf(undone, [custom('a'), custom('d')])).toEqual(['outcomes', 'comparator']);
  });

  describe('a PICO concept removed and added again from the protocol has its own hue', () => {
    const [p1, p2] = [of('p1', 'population'), of('p2', 'population')];

    it('and a later Undo of the old one moves nothing', () => {
      const again = after([p1], [p2]);
      expect(again.of.get('p2')).toBe('population');
      expect(huesOf(assignHues(again, 0, [p1, p2]), [p1, p2])).toEqual([null, 'population']);
    });

    it('and the old one takes no colour that another element needs later', () => {
      const [index, outcomes] = [PICO[1], PICO[3]];
      const known = after([p1, index], [index], [index, p2], [p1, index, p2], [p1, index], [p1, index, outcomes]);
      expect(huesOf(known, [p1, index, outcomes])).toEqual([null, 'index', 'outcomes']);
    });

    it('with no hue free, the old one comes back neutral', () => {
      const others = PICO.slice(1);
      const known = after([p1, ...others], [...others, p2], [p1, ...others, p2]);
      expect(huesOf(known, [p1, ...others, p2])).toEqual([null, 'index', 'comparator', 'outcomes', 'population']);
    });
  });

  it('a PICO concept takes its hue from a removed custom one', () => {
    expect(after([custom('a')], [of('b', 'outcomes')]).of.get('b')).toBe('outcomes');
  });

  it('a PICO concept whose hue is taken is neutral until the page opens again', () => {
    const customs = ['a', 'b', 'c', 'd'].map(custom);
    const concepts = [...customs, POPULATION];
    const known = after(customs, concepts);
    expect(huesOf(known, concepts)).toEqual(['outcomes', 'comparator', 'index', 'population', null]);
    expect(assignHues(NO_HUES, 0, concepts).of.get('p')).toBe('population');
  });

  it('a PICO concept whose hue is taken takes no other, though one is free', () => {
    const known = after([custom('a')], [custom('a'), of('o', 'outcomes')]);
    expect(huesOf(known, [custom('a'), of('o', 'outcomes')])).toEqual(['outcomes', null]);
  });

  it('a second concept of one element is neutral: the colour of another element would lie', () => {
    const two = [of('p1', 'population'), of('p2', 'population'), of('o', 'outcomes')];
    expect(huesOf(after(two), two)).toEqual(['population', null, 'outcomes']);
    // Also when the first is known already.
    expect(after([two[0]], [two[1], two[0]]).of.get('p2')).toBeNull();
  });

  describe('another revision forgets what is gone and keeps what stays', () => {
    it('new ids after nothing are as at first sight', () => {
      const emptied = assignHues(after([custom('a'), custom('b')]), 1, []);
      expect(emptied).toEqual({revision: 1, of: new Map()});
      const known = assignHues(emptied, 1, [custom('n')]);
      expect([...known.of]).toEqual([['n', 'outcomes']]);
    });

    it('a known id among new ones keeps its hue', () => {
      const known = assignHues(after([custom('a'), custom('b')]), 1, [custom('n'), custom('b')]);
      expect([...known.of].sort()).toEqual([
        ['b', 'comparator'],
        ['n', 'outcomes'],
      ]);
    });
  });

  it('other ids without another revision do not restart the map', () => {
    const known = after([custom('a')], [custom('n')]);
    expect(huesOf(known, [custom('a'), custom('n')])).toEqual(['outcomes', 'comparator']);
  });

  it('no concept leaves the map alone', () => {
    const known = after(PICO);
    expect(assignHues(known, 0, [])).toBe(known);
  });

  it('nothing new gives the same object', () => {
    const known = after(PICO);
    expect(assignHues(known, 0, [...PICO].reverse())).toBe(known);
    // Another revision once, and then no more: it is set while rendering.
    const next = assignHues(known, 1, PICO);
    expect(next.revision).toBe(1);
    expect(assignHues(next, 1, PICO)).toBe(next);
  });
});
