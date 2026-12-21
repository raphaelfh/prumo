/**
 * What the Analysis table prints for a value cell, pinned against what actually
 * reaches it: the payload goes through `JSON.parse`, so a JSON number arrives as
 * a JS number and a stored text arrives as a string. The server sends text for a
 * value stored as text (`"0.50"`), and the table prints a string untouched. A
 * JSON number can only print as `String(number)`: the stored spelling is gone
 * once it is parsed, so the cases below that differ from the stored spelling are
 * the backend's to keep exact: an integer a JS number cannot hold (beyond 2^53) is sent
 * as text. The exponent form and `-0` a user typed are already gone at write time
 * (the value contract stores a JSON number), so no read can restore them.
 */
import {render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it} from 'vitest';

import {AnalysisTable} from '@/components/analysis/AnalysisTable';
import type {AnalysisRow} from '@/services/extractionAnalysisService';

const ART = '11111111-1111-4111-8111-111111111111';

/** One row whose estimate cell is the given raw JSON, parsed the way the API client parses it. */
function estimateCell(rawJson: string): string {
  const estimate = JSON.parse(rawJson) as AnalysisRow['estimate'];
  const row: AnalysisRow = {
    unit_key: 'u1', article_id: ART, article_label: 'Smith 2020',
    outcome: null, timepoint: null, model: null, cohort: null, measure: null,
    estimate, lower: null, upper: null, se: null, n: null, events: null, unit: null,
    flags: [], gaps: [], values: [],
  };
  const {unmount} = render(
    <MemoryRouter>
      <AnalysisTable projectId="p1" rows={[row]} />
    </MemoryRouter>,
  );
  const cells = screen.getAllByRole('cell');
  // identity x4, measure, then estimate.
  const text = cells[5]?.textContent ?? '';
  unmount();
  return text;
}

describe('AnalysisTable value cells', () => {
  it.each([
    ['text "0.50" keeps its trailing zero', '"0.50"', '0.50'],
    ['text "1e-3" stays as stored', '"1e-3"', '1e-3'],
    ['text "1,5" gets no locale handling', '"1,5"', '1,5'],
    ['text with a leading plus stays', '"+0.5"', '+0.5'],
    ['a JSON number 0.5', '0.5', '0.5'],
    ['an integer', '1200', '1200'],
    ['zero', '0', '0'],
    ['a negative number', '-0.25', '-0.25'],
    ['a boolean', 'true', 'true'],
    ['null prints nothing', 'null', ''],
  ])('%s', (_name, json, shown) => {
    expect(estimateCell(json)).toBe(shown);
  });

  // Actual behaviour of a JSON number, documented rather than corrected: the
  // stored spelling does not survive JSON.parse, and the table adds no formatting.
  it('prints a tiny JSON number in exponent notation (1e-7), as JS spells it', () => {
    expect(estimateCell('1e-7')).toBe('1e-7');
  });

  it('keeps 0.000001 in plain notation, the last magnitude before JS switches to exponent', () => {
    expect(estimateCell('0.000001')).toBe('0.000001');
  });

  it('prints a huge JSON number in exponent notation (1e21)', () => {
    expect(estimateCell('1e21')).toBe('1e+21');
  });

  it('prints a negative zero as 0: JSON.parse keeps -0 but String() drops the sign', () => {
    expect(estimateCell('-0')).toBe('0');
  });

  it('shows an integer beyond 2^53 with every digit: the server sends it as text, never as a JSON number', () => {
    // A JSON number this large is rounded by JSON.parse before the table sees it, so the
    // backend (analysis adapter `_scalar`) sends it as its digits, the same text the export carries.
    expect(estimateCell('"12345678901234567890"')).toBe('12345678901234567890');
    expect(estimateCell('"-9007199254740993"')).toBe('-9007199254740993');
  });

  it('prints a safe integer at the limit as a number', () => {
    expect(estimateCell('9007199254740991')).toBe('9007199254740991');
  });
});
