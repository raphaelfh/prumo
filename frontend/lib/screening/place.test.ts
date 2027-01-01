import {describe, expect, it} from 'vitest';

import {isLanding, PLACE_PARAMS, screeningPlace, type ScreeningPlace} from './place';

const ROLES = {manager: true, reviewer: false, viewer: false} as const;
const CALLERS = Object.entries(ROLES).map(([who, canManage]) => ({who, canManage}));

const LIST: Omit<ScreeningPlace, 'replaceWith'> = {view: 'list', phase: 'title_abstract', show: null, record: null, setup: false};
const SETUP = {...LIST, setup: true};
const FULL = {...LIST, phase: 'full_text'} as const;
const ALL = {...LIST, show: 'all'} as const;
const FULL_ALL = {...FULL, show: 'all'} as const;
const LOOK = {...LIST, view: 'second_look'} as const;

/** The address, what it opens for everybody, and the address that takes its place (null: it stays). */
const FOR_ALL: [string, Omit<ScreeningPlace, 'replaceWith'>, string | null][] = [
  ['', LIST, null],
  ['screeningTab=title_abstract', LIST, null],
  ['screeningTab=nonsense', LIST, 'screeningTab=title_abstract'],
  ['screeningTab=settings', SETUP, 'screeningTab=title_abstract'],
  ['screeningTab=settings&article=a1&status=all&show=all', SETUP, 'screeningTab=title_abstract'],
  // The filter: one that nobody knows says nothing.
  ['screeningTab=title_abstract&show=to_screen', {...LIST, show: 'to_screen'}, null],
  ['screeningTab=title_abstract&show=answered', {...LIST, show: 'answered'}, null],
  ['screeningTab=title_abstract&show=all', ALL, null],
  ['show=answered', {...LIST, show: 'answered'}, null],
  ['screeningTab=title_abstract&show=nonsense', LIST, 'screeningTab=title_abstract'],
  // Addresses of before the list was the page.
  ['screeningTab=title_abstract&status=to_screen', {...LIST, show: 'to_screen'}, 'screeningTab=title_abstract&show=to_screen'],
  ['screeningTab=title_abstract&status=conflict', LOOK, 'screeningTab=second_look'],
  ['status=conflict', LOOK, 'screeningTab=second_look'],
  ...['all', 'waiting', 'in_review', 'included', 'excluded', 'maybe', 'gone'].map(
    (status): [string, Omit<ScreeningPlace, 'replaceWith'>, string] => [
      `screeningTab=title_abstract&status=${status}`,
      ALL,
      'screeningTab=title_abstract&show=all',
    ],
  ),
  ['screeningTab=all_records', ALL, 'screeningTab=title_abstract&show=all'],
  ['screeningTab=all_records&article=a1', {...ALL, record: 'a1'}, 'screeningTab=title_abstract&article=a1&show=all'],
  ['screeningTab=all_records&article=', ALL, 'screeningTab=title_abstract&show=all'],
  // The queue is an address of its own; its current record is not in it.
  ['screeningTab=title_abstract&read=1', {...LIST, view: 'queue'}, null],
  ['screeningTab=title_abstract&read=1&show=all', {...LIST, view: 'queue'}, 'screeningTab=title_abstract&read=1'],
  // A record: `view` is where Back goes, and the filter goes with it.
  ['screeningTab=title_abstract&article=a1', {...LIST, record: 'a1'}, null],
  ['screeningTab=title_abstract&show=answered&article=a1', {...LIST, show: 'answered', record: 'a1'}, null],
  ['article=a1', {...LIST, record: 'a1'}, null],
  ['screeningTab=title_abstract&article=a1&status=conflict', {...LIST, record: 'a1'}, 'screeningTab=title_abstract&article=a1'],
  ['screeningTab=title_abstract&read=1&article=a1', {...LIST, view: 'queue', record: 'a1'}, null],
  ['screeningTab=second_look', LOOK, null],
  ['screeningTab=second_look&show=all', LOOK, 'screeningTab=second_look'],
  ['screeningTab=second_look&article=a1', {...LOOK, record: 'a1'}, null],
  // Parameters of full text mean nothing at title and abstract.
  ['screeningTab=title_abstract&list=1&pdf=missing&phase=full_text', LIST, 'screeningTab=title_abstract'],
  ['screeningTab=title_abstract&show=all&pdf=missing', ALL, 'screeningTab=title_abstract&show=all'],
  ['screeningTab=second_look&phase=full_text', LOOK, 'screeningTab=second_look'],
  ['screeningTab=second_look&article=a1&phase=nonsense', {...LOOK, record: 'a1'}, 'screeningTab=second_look&article=a1'],
  // A full-text record that was opened from To resolve.
  ['screeningTab=second_look&article=a1&phase=full_text', {...FULL, view: 'second_look', record: 'a1'}, null],
  // Full text: the list and its filter, the queue, one record.
  ['screeningTab=full_text', FULL, null],
  ['screeningTab=full_text&show=all', FULL_ALL, null],
  ['screeningTab=full_text&show=all&pdf=missing', FULL_ALL, null],
  ['screeningTab=full_text&show=all&pdf=nonsense', FULL_ALL, 'screeningTab=full_text&show=all'],
  // Which PDFs are there is asked of every report only.
  ['screeningTab=full_text&show=to_screen&pdf=missing', {...FULL, show: 'to_screen'}, null],
  ['screeningTab=full_text&show=answered&pdf=missing', {...FULL, show: 'answered'}, null],
  ['screeningTab=full_text&status=to_screen', {...FULL, show: 'to_screen'}, 'screeningTab=full_text&show=to_screen'],
  ['screeningTab=full_text&status=to_screen&pdf=missing', {...FULL, show: 'to_screen'}, 'screeningTab=full_text&pdf=missing&show=to_screen'],
  ['screeningTab=full_text&read=1', {...FULL, view: 'queue'}, null],
  ['screeningTab=full_text&list=1', FULL_ALL, 'screeningTab=full_text&show=all'],
  ['screeningTab=full_text&list=1&pdf=missing', FULL_ALL, 'screeningTab=full_text&pdf=missing&show=all'],
  ['screeningTab=full_text&list=1&pdf=attached', FULL_ALL, 'screeningTab=full_text&pdf=attached&show=all'],
  ['screeningTab=full_text&list=1&pdf=nonsense', FULL_ALL, 'screeningTab=full_text&show=all'],
  ['screeningTab=full_text&list=1&status=conflict', FULL_ALL, 'screeningTab=full_text&show=all'],
  ['screeningTab=full_text&pdf=missing', FULL_ALL, 'screeningTab=full_text&pdf=missing&show=all'],
  ['screeningTab=full_text&pdf=nonsense', FULL, 'screeningTab=full_text'],
  ['screeningTab=full_text&status=excluded', FULL_ALL, 'screeningTab=full_text&show=all'],
  ['screeningTab=full_text&status=all&pdf=attached', FULL_ALL, 'screeningTab=full_text&pdf=attached&show=all'],
  // To resolve holds both phases, so its list names none.
  ['screeningTab=full_text&status=conflict', LOOK, 'screeningTab=second_look'],
  ['screeningTab=full_text&status=conflict&pdf=missing', LOOK, 'screeningTab=second_look'],
  ['screeningTab=full_text&article=a1', {...FULL, record: 'a1'}, null],
  ['screeningTab=full_text&status=conflict&article=a1', {...FULL, record: 'a1'}, 'screeningTab=full_text&article=a1'],
  ['screeningTab=full_text&read=1&article=a1', {...FULL, view: 'queue', record: 'a1'}, null],
  ['screeningTab=full_text&read=1&list=1&pdf=missing', {...FULL, view: 'queue'}, 'screeningTab=full_text&read=1'],
  ['screeningTab=full_text&article=a1&show=all&pdf=missing', {...FULL_ALL, record: 'a1'}, null],
  ['screeningTab=full_text&article=a1&list=1&pdf=missing', {...FULL_ALL, record: 'a1'}, 'screeningTab=full_text&article=a1&pdf=missing&show=all'],
  ['screeningTab=full_text&article=a1&read=1&list=1&pdf=missing', {...FULL, view: 'queue', record: 'a1'}, 'screeningTab=full_text&article=a1&read=1'],
  ['screeningTab=full_text&article=', FULL, 'screeningTab=full_text'],
  ['screeningTab=ai_check', {...LIST, view: 'ai_check'}, null],
];

it('names every parameter that says where in a view', () => {
  expect(PLACE_PARAMS).toEqual(['article', 'phase', 'read', 'show', 'pdf', 'list', 'status', 'compare']);
});

describe.each(CALLERS)('screeningPlace: $who', ({canManage}) => {
  const at = (search: string) => {
    const {replaceWith, ...place} = screeningPlace(new URLSearchParams(search), {canManage});
    return {place, address: replaceWith?.toString() ?? null};
  };

  it.each(FOR_ALL)('?%s', (search, place, address) => {
    expect(at(search)).toEqual({place, address});
    // Once: the new address asks for no other, and opens the same (Setup is opened by the old one).
    if (address !== null) expect(at(address)).toEqual({place: {...place, setup: false}, address: null});
  });

  it('duplicates: managers, also on a named group; the list for others', () => {
    for (const search of ['screeningTab=duplicates', 'screeningTab=duplicates&article=a1']) {
      expect(at(search)).toEqual(
        canManage
          ? {place: {...LIST, view: 'duplicates'}, address: null}
          : {place: LIST, address: 'screeningTab=title_abstract'},
      );
    }
  });

  it('the old Calibration address opens Setup', () => {
    expect(at('tab=screening&screeningTab=calibration&article=a1')).toEqual({
      place: {...LIST, setup: true},
      address: 'tab=screening&screeningTab=title_abstract',
    });
  });

  it('keeps every other parameter of the page', () => {
    expect(at('tab=screening&screeningTab=settings&x=1').address).toBe('tab=screening&screeningTab=title_abstract&x=1');
  });
});

describe('isLanding: Screening opened with no place named', () => {
  it.each(['', 'tab=screening', 'tab=screening&x=1'])('?%s is one', (search) => {
    expect(isLanding(new URLSearchParams(search))).toBe(true);
  });

  it.each(['screeningTab=title_abstract', 'screeningTab=nonsense', ...PLACE_PARAMS.map((name) => `${name}=1`)])(
    '?%s names a place',
    (search) => {
      expect(isLanding(new URLSearchParams(search))).toBe(false);
    },
  );
});
