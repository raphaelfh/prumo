import {render, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {ChangeList} from '@/components/protocol/ChangeList';
import type {FieldChange} from '@/lib/protocol/changes';

const render1 = (...changes: FieldChange[]) => render(<ChangeList changes={changes} labels={{}} />);
const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

describe('ChangeList', () => {
  it('says "Order changed" for a list with the same items in another order', () => {
    render1({key: 'review_keywords', before: ['a', 'b'], after: ['b', 'a']});
    expect(within(row('Keywords')).getByText('Order changed')).toBeInTheDocument();
  });

  it('shows a stage phase it does not know by its raw name', () => {
    render1({
      key: 'protocol_metadata.review_stage',
      before: {pilot: 'not_started'},
      after: {pilot: 'not_started', mystery_phase: 'started'},
    });
    expect(row('Stage of the review').textContent).toContain('mystery_phase');
  });

  it('has no heading without a line under it', () => {
    render1(
      {key: 'review_keywords', before: ['a', 'a'], after: ['a']},
      {key: 'review_title', before: 'Same', after: 'Same'},
      {key: 'protocol_metadata.databases', before: ['x', 'y'], after: ['y', 'x']},
    );
    for (const item of screen.getAllByRole('listitem')) {
      const heading = item.querySelector('p')?.textContent ?? '';
      expect((item.textContent ?? '').length, heading).toBeGreaterThan(heading.length);
    }
  });

  it('says "Kept as it is" for a chosen field that reads the same, empty or not', () => {
    render1({key: 'review_title', before: '', after: ''}, {key: 'review_keywords', before: [], after: []});
    expect(screen.getAllByText('Kept as it is')).toHaveLength(2);
  });

  it('keeps duplicate items apart: no colliding keys', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render1({key: 'review_keywords', before: [], after: ['dup', 'dup']});
    expect(screen.getAllByText('dup')).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('marks removed and added with a hidden sign, strikes only the removed, underlines neither', () => {
    render1({key: 'review_title', before: 'Old', after: 'New'});
    const removed = screen.getByText('Old');
    const added = screen.getByText('New');
    expect(removed.tagName).toBe('DEL');
    expect(removed.className).toContain('line-through');
    expect(added.className).not.toContain('line-through');
    expect(added.className).toContain('no-underline');
    expect(removed.className).not.toContain('underline');
    const signs = [...document.querySelectorAll('[aria-hidden="true"]')].map((el) => el.textContent);
    expect(signs).toEqual(['−', '+']);
    expect(screen.getByText('Removed')).toHaveClass('sr-only');
  });
});
