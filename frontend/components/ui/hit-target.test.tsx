/**
 * Checkbox and RadioGroupItem keep a 16px glyph but reach a 24x24 target
 * (WCAG 2.5.8) through an `after:` pseudo-element 5px past the 14px padding box, so the layout does not
 * shift; to a finger the checkbox reaches 44px, 15px past its padding box. jsdom has no layout: this pins the class contract.
 */
import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {Checkbox} from './checkbox';
import {RadioGroup, RadioGroupItem} from './radio-group';

const HIT = ['relative', 'h-4', 'w-4', 'after:absolute', 'after:-inset-[5px]'];

describe('24px hit area on a 16px glyph', () => {
  it('Checkbox', () => {
    render(<Checkbox aria-label="Agree" />);
    expect(screen.getByRole('checkbox')).toHaveClass(...HIT, '[@media(pointer:coarse)]:after:-inset-[15px]');
  });
  it('RadioGroupItem', () => {
    render(
      <RadioGroup>
        <RadioGroupItem value="a" aria-label="A" />
      </RadioGroup>,
    );
    expect(screen.getByRole('radio')).toHaveClass(...HIT);
  });
});
