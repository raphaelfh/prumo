import {describe, expect, it} from 'vitest';

import {screeningPlace, type ScreeningPlace} from './place';

const ROLES = {manager: true, reviewer: false, viewer: false} as const;
const CALLERS = Object.entries(ROLES).flatMap(([role, canManage]) =>
  [false, true].map((chosen) => ({who: `${role}, ${chosen ? 'after' : 'before'} a choice`, canManage, chosen})),
);

const HOME: Omit<ScreeningPlace, 'replaceWith'> = {view: 'home', record: null, setup: false};
const SETUP = {...HOME, setup: true};

/** The address, what it opens for everybody, and the address that takes its place (null: it stays). */
const FOR_ALL: [string, Omit<ScreeningPlace, 'replaceWith'>, string | null][] = [
  ['', HOME, null],
  ['screeningTab=title_abstract', HOME, null],
  ['screeningTab=nonsense', HOME, 'screeningTab=title_abstract'],
  ['screeningTab=settings', SETUP, 'screeningTab=title_abstract'],
  ['screeningTab=settings&article=a1&status=all', SETUP, 'screeningTab=title_abstract'],
  ['screeningTab=title_abstract&status=to_screen', HOME, 'screeningTab=title_abstract'],
  ['screeningTab=title_abstract&status=conflict', {...HOME, view: 'second_look'}, 'screeningTab=second_look'],
  ['status=conflict', {...HOME, view: 'second_look'}, 'screeningTab=second_look'],
  ...['all', 'waiting', 'in_review', 'included', 'excluded', 'maybe', 'gone'].map(
    (status): [string, Omit<ScreeningPlace, 'replaceWith'>, string] => [
      `screeningTab=title_abstract&status=${status}`,
      {...HOME, view: 'all_records'},
      'screeningTab=all_records',
    ],
  ),
  // The queue is an address of its own; its current record is not in it.
  ['screeningTab=title_abstract&read=1', {...HOME, view: 'queue'}, null],
  // A record: `view` is where Back goes.
  ['screeningTab=title_abstract&article=a1', {...HOME, record: 'a1'}, null],
  ['article=a1', {...HOME, record: 'a1'}, null],
  ['screeningTab=title_abstract&article=a1&status=conflict', {...HOME, record: 'a1'}, 'screeningTab=title_abstract&article=a1'],
  ['screeningTab=title_abstract&read=1&article=a1', {...HOME, view: 'queue', record: 'a1'}, null],
  ['screeningTab=second_look', {...HOME, view: 'second_look'}, null],
  ['screeningTab=second_look&article=a1', {...HOME, view: 'second_look', record: 'a1'}, null],
  ['screeningTab=all_records', {...HOME, view: 'all_records'}, null],
  ['screeningTab=all_records&article=a1', {...HOME, view: 'all_records', record: 'a1'}, null],
  ['screeningTab=all_records&article=', {...HOME, view: 'all_records'}, 'screeningTab=all_records'],
  // Full text reads its own address, as today.
  ['screeningTab=full_text', {...HOME, view: 'full_text'}, null],
  ['screeningTab=full_text&status=conflict&pdf=missing&article=a1', {...HOME, view: 'full_text'}, null],
];

describe.each(CALLERS)('screeningPlace: $who', ({canManage, chosen}) => {
  const at = (search: string) => {
    const {replaceWith, ...place} = screeningPlace(new URLSearchParams(search), {canManage, chosen});
    return {place, address: replaceWith?.toString() ?? null};
  };

  it.each(FOR_ALL)('?%s', (search, place, address) => {
    expect(at(search)).toEqual({place, address});
    // Once: the new address asks for no other, and opens the same (Setup is opened by the old one).
    if (address !== null) expect(at(address)).toEqual({place: {...place, setup: false}, address: null});
  });

  it('duplicates: managers, also on a named group; home for others', () => {
    for (const search of ['screeningTab=duplicates', 'screeningTab=duplicates&article=a1']) {
      expect(at(search)).toEqual(
        canManage
          ? {place: {...HOME, view: 'duplicates'}, address: null}
          : {place: HOME, address: 'screeningTab=title_abstract'},
      );
    }
  });

  it('calibration: managers once a choice is stored; home otherwise', () => {
    expect(at('screeningTab=calibration')).toEqual(
      canManage && chosen
        ? {place: {...HOME, view: 'calibration'}, address: null}
        : {place: HOME, address: 'screeningTab=title_abstract'},
    );
  });

  it('keeps every other parameter of the page', () => {
    expect(at('tab=screening&screeningTab=settings&x=1').address).toBe('tab=screening&screeningTab=title_abstract&x=1');
  });
});
