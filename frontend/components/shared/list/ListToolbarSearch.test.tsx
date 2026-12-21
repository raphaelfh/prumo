import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {ListToolbarSearch} from './ListToolbarSearch';

describe('ListToolbarSearch', () => {
  it('is a standard field: resting border and the visible focus ring, never suppressed', () => {
    render(<ListToolbarSearch placeholder="Search" value="" onChange={() => {}} />);
    const input = screen.getByPlaceholderText('Search');
    expect(input).toHaveClass('border-input', 'h-8', 'focus-visible:ring-2');
    expect(input.className).not.toMatch(/ring-0|border-transparent/);
  });
});
