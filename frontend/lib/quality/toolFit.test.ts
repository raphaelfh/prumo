import {describe, expect, it} from 'vitest';

import {fitsReviewType, toolsByFit} from './toolFit';

const CATALOGUE = [
  {id: 'q', instrument: 'quadas2' as const},
  {id: 'p', instrument: 'probast' as const},
  {id: 'pa', instrument: 'probast_ai' as const},
  {id: 'c', instrument: 'custom' as const},
];
const order = (type: string | null) => toolsByFit(CATALOGUE, type).map((tool) => tool.id);

describe('toolFit', () => {
  it('puts the tools made for the review type first', () => {
    expect(order('predictive_model')).toEqual(['p', 'pa', 'q', 'c']);
    expect(order('diagnostic')).toEqual(['q', 'p', 'pa', 'c']);
  });

  it.each([null, 'interventional', 'other'])('keeps the catalogue order when none is made for it (%s)', (type) => {
    expect(order(type)).toEqual(['q', 'p', 'pa', 'c']);
    expect(CATALOGUE.some((tool) => fitsReviewType(tool.instrument, type))).toBe(false);
  });
});
