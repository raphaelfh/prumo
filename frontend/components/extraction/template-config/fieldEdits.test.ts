import {describe, expect, it} from 'vitest';

import {typeChangeUpdates, undoUpdates} from './fieldEdits';
import {buildTemplateTree} from './templateTree';

const OPTION_CLEARS = {
  allowed_values: null,
  allow_other: false,
  other_label: null,
  other_placeholder: null,
};
const UNIT_CLEARS = {unit: null, allowed_units: null};

describe('typeChangeUpdates', () => {
  it('keeps units and clears options when the new type is a number', () => {
    expect(typeChangeUpdates('number')).toEqual({field_type: 'number', ...OPTION_CLEARS});
  });

  it.each(['select', 'multiselect'])('keeps options and clears units for %s', (fieldType) => {
    expect(typeChangeUpdates(fieldType)).toEqual({field_type: fieldType, ...UNIT_CLEARS});
  });

  it('clears both groups for a type that supports neither', () => {
    expect(typeChangeUpdates('text')).toEqual({
      field_type: 'text',
      ...OPTION_CLEARS,
      ...UNIT_CLEARS,
    });
  });
});

describe('undoUpdates', () => {
  const [section] = buildTemplateTree(
    [{id: 's1', name: 's', label: 'S'}],
    [
      {
        id: 'f1',
        entity_type_id: 's1',
        name: 'sex',
        label: 'Sex',
        field_type: 'select',
        allowed_values: [{value: 'm', label: 'Male'}],
        allow_other: true,
        other_label: 'Else',
      },
    ],
  );

  it('names exactly the columns the write changes, with what they hold now', () => {
    expect(undoUpdates(section.fields[0], {label: 'Gender', description: 'x'})).toEqual({
      label: 'Sex',
      description: null,
    });
  });

  it('brings the options back with the type they belong to', () => {
    expect(undoUpdates(section.fields[0], typeChangeUpdates('text'))).toEqual({
      field_type: 'select',
      allowed_values: [{value: 'm', label: 'Male'}],
      allow_other: true,
      other_label: 'Else',
      other_placeholder: null,
      unit: null,
      allowed_units: null,
    });
  });

  it('goes back to a type without what was entered since for the new one', () => {
    const text = {...section.fields[0], fieldType: 'text', allowedValues: null};
    expect(undoUpdates(text, typeChangeUpdates('select'))).toMatchObject({field_type: 'text', allowed_values: null});
  });
});
