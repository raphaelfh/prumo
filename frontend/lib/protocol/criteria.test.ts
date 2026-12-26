import {describe, expect, it} from 'vitest';

import {protocolReadWith} from '@/test/helpers/protocolFixtures';

import {columnOf, CRITERIA_COLUMNS, emptyColumns, moveCriterion, placeBack, type ColumnId, type CriterionMove} from './criteria';
import {PROTOCOL_FIELDS, PROTOCOL_KEYS, type ProtocolFieldKey} from './fields';

const POP: ProtocolFieldKey = 'picots.population.inclusion';
const OUT: ProtocolFieldKey = 'picots.outcomes.inclusion';
const doc = (values: Record<string, string | string[]>) => protocolReadWith(values).document;
const moved = (result: ReturnType<typeof moveCriterion>) => result as CriterionMove;

describe('criteria columns', () => {
  it('has seven columns in the order of the spec and every criteria field exactly once', () => {
    expect(CRITERIA_COLUMNS.map((column) => column.id)).toEqual([
      'population',
      'index_models',
      'comparator_models',
      'outcomes',
      'timing',
      'setting_and_intended_use',
      'general',
    ]);
    const lists = CRITERIA_COLUMNS.flatMap((column) => [column.inclusion, column.exclusion]);
    expect([...lists].sort()).toEqual(PROTOCOL_KEYS.filter((key) => PROTOCOL_FIELDS[key].control === 'criteria').sort());
    expect(CRITERIA_COLUMNS.map((column) => column.description)).toEqual([
      ...CRITERIA_COLUMNS.slice(0, 6).map((column) => `picots.${column.id}.description`),
      undefined,
    ]);
  });

  it('knows the column of a description, an Include and an Exclude', () => {
    expect(columnOf('picots.timing.description')?.id).toBe('timing');
    expect(columnOf('picots.timing.exclusion')?.id).toBe('timing');
    expect(columnOf('eligibility_criteria.inclusion')?.id).toBe('general');
    expect(columnOf('eligibility_criteria.notes')).toBeUndefined();
  });
});

describe('placeBack', () => {
  const stored = ['A', 'B', 'C'];
  it('goes after the nearest stored neighbour before it, else before the next one, else last', () => {
    expect(placeBack(['A', 'C'], 'B', stored)).toEqual(['A', 'B', 'C']);
    expect(placeBack(['B', 'C'], 'A', stored)).toEqual(['A', 'B', 'C']);
    expect(placeBack([' A ', 'X'], 'C', stored)).toEqual([' A ', 'C', 'X']);
    expect(placeBack(['X'], 'B', stored)).toEqual(['X', 'B']);
  });
});

describe('moveCriterion', () => {
  const none = doc({});

  it('moves to the end of the same side of another element', () => {
    const values = doc({[POP]: ['Adults', 'Stroke'], [OUT]: ['AUROC']});
    expect(moveCriterion(values, none, POP, 1, 'outcomes')).toEqual({
      text: 'Stroke',
      from: POP,
      to: OUT,
      source: ['Adults'],
      target: ['AUROC', 'Stroke'],
      index: 1,
    });
  });

  it('never changes side: every criteria field to every column', () => {
    for (const from of CRITERIA_COLUMNS.flatMap((column) => [column.inclusion, column.exclusion])) {
      for (const {id} of CRITERIA_COLUMNS) {
        const result = moveCriterion(doc({[from]: ['x']}), none, from, 0, id);
        if (id === columnOf(from)?.id) expect(result).toBeNull();
        else {
          expect(moved(result).to.split('.').at(-1)).toBe(from.split('.').at(-1));
          expect(columnOf(moved(result).to)?.id).toBe(id);
        }
      }
    }
  });

  it('moving back leaves the lists as they were stored', () => {
    const stored = doc({[POP]: ['A', 'B', 'C']});
    ['A', 'B', 'C'].forEach((text, index) => {
      const away = moved(moveCriterion(stored, stored, POP, index, 'outcomes'));
      const back = moved(moveCriterion(doc({[POP]: away.source, [OUT]: away.target}), stored, OUT, 0, 'population'));
      expect(back.target).toEqual(['A', 'B', 'C']);
      expect(back.source).toEqual([]);
      expect(back.index).toBe(index);
      expect(back.text).toBe(text);
    });
  });

  it('moves nothing when the destination already holds the text', () => {
    const values = doc({[POP]: ['Stroke'], [OUT]: ['AUROC', ' Stroke ']});
    expect(moveCriterion(values, none, POP, 0, 'outcomes')).toEqual({already: OUT, text: 'Stroke'});
  });

  it('does not move a blank row, to its own column, or a row that is gone', () => {
    const values = doc({[POP]: ['Adults', '  ']});
    expect(moveCriterion(values, none, POP, 1, 'outcomes')).toBeNull();
    expect(moveCriterion(values, none, POP, 0, 'population' as ColumnId)).toBeNull();
    expect(moveCriterion(values, none, POP, 7, 'outcomes')).toBeNull();
  });
});

describe('columnOf', () => {
  // The general criteria have no description: an absent key must not be taken for it.
  it('never matches no key', () => {
    expect(columnOf(undefined as never)).toBeUndefined();
  });
});

describe('emptyColumns', () => {
  const WAITING = ['comparator_models', 'outcomes', 'timing'] as const;

  it('names the slots that hold no description, include or exclude', () => {
    expect(emptyColumns(doc({'picots.outcomes.exclusion': ['Cost']}), WAITING)).toEqual(['comparator_models', 'timing']);
    expect(emptyColumns(doc({'picots.timing.description': 'At one year'}), WAITING)).toEqual(['comparator_models', 'outcomes']);
    expect(emptyColumns(doc({'picots.comparator_models.inclusion': ['Placebo']}), WAITING)).toEqual(['outcomes', 'timing']);
  });

  it('counts blank text and blank rows as nothing, and asks only of the slots given', () => {
    const values = doc({'picots.outcomes.description': '  ', 'picots.outcomes.inclusion': [' ']});
    expect(emptyColumns(values, ['outcomes'])).toEqual(['outcomes']);
    expect(emptyColumns(values, [])).toEqual([]);
  });
});
