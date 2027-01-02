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

  it('shows its key until there is a text, and never on touch', () => {
    const search = (value: string) => <ListToolbarSearch placeholder="Search" shortcut={['mod', 'F']} value={value} onChange={() => {}} />;
    const {container, rerender} = render(search(''));
    expect(container.querySelector('kbd')).toHaveTextContent(/F$/);
    expect(container.querySelector('kbd')).toHaveClass('[@media(pointer:coarse)]:hidden');
    rerender(search('trial'));
    expect(container.querySelector('kbd')).toBeNull();
  });
});
