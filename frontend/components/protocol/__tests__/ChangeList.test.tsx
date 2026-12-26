import {render, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {ChangeList, ClashSides} from '@/components/protocol/ChangeList';
import type {FieldChange} from '@/lib/protocol/changes';

const render1 = (...changes: FieldChange[]) => render(<ChangeList changes={changes} labels={{}} />);
const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

describe('ChangeList', () => {
  it('clamps a text of more than three lines, however short', () => {
    render(<ClashSides fieldKey="review_rationale" theirs={'a\n'.repeat(59) + 'a'} mine={'b\nb\nb'} />);
    expect(screen.getAllByRole('button', {name: 'Show more'})).toHaveLength(1);
    expect(document.querySelector('.line-clamp-3')?.textContent).toMatch(/^a/);
  });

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

  it('names the condition as the review type does', () => {
    render(<ChangeList changes={[{key: 'condition_studied', before: '', after: 'Stroke'}]} labels={{condition_studied: 'Target condition'}} />);
    expect(screen.getByText('Target condition')).toBeInTheDocument();
    expect(screen.queryByText('Condition')).toBeNull();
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

describe('ClashSides', () => {
  const side = (name: string) => screen.getByRole('group', {name});

  it('for a list shows what each side has that the other has not, and how many they share', () => {
    render(<ClashSides fieldKey="picots.population.inclusion" theirs={['Adults', 'Theirs one', 'Both']} mine={['Adults', 'Both', 'Mine one', 'Mine two']} />);
    expect(side('Theirs')).toHaveTextContent(/^TheirsTheirs one$/);
    expect(side('Yours')).toHaveTextContent(/^YoursMine oneMine two$/);
    expect(screen.getByText('In both lists: 2')).toBeInTheDocument();
  });

  it('says so when one side only took items out, and when it is empty', () => {
    const {rerender} = render(<ClashSides fieldKey="review_keywords" theirs={['a', 'b']} mine={['a']} />);
    expect(side('Theirs')).toHaveTextContent(/^Theirsb$/);
    expect(side('Yours')).toHaveTextContent('Nothing else');
    rerender(<ClashSides fieldKey="review_keywords" theirs={['a']} mine={[]} />);
    expect(side('Yours')).toHaveTextContent('Empty');
    expect(screen.queryByText(/In both lists/)).toBeNull();
  });

  it('shows both orders of a list that only changed its order', () => {
    render(<ClashSides fieldKey="review_keywords" theirs={['a', 'b']} mine={['b', 'a']} />);
    expect(side('Theirs')).toHaveTextContent(/^Theirsab$/);
    expect(side('Yours')).toHaveTextContent(/^Yoursba$/);
    expect(screen.getByText('The same items in another order')).toBeInTheDocument();
  });

  it('does not speak of order when both lists came to read the same', () => {
    render(<ClashSides fieldKey="review_keywords" theirs={['a', 'b']} mine={['a', ' b ']} />);
    expect(screen.queryByText('The same items in another order')).toBeNull();
    expect(screen.getByText('In both lists: 2')).toBeInTheDocument();
  });

  it('names the phases of the stage that differ, in words', () => {
    render(
      <ClashSides
        fieldKey="protocol_metadata.review_stage"
        theirs={{pilot: 'completed', searching: 'started'}}
        mine={{pilot: 'completed', searching: 'completed', rob: 'started'}}
      />,
    );
    expect(side('Theirs')).toHaveTextContent('Formal searching / study identification: Started');
    expect(side('Theirs')).toHaveTextContent('Risk of bias / quality assessment: Not started');
    expect(side('Yours')).toHaveTextContent('Formal searching / study identification: Completed');
    expect(side('Yours')).toHaveTextContent('Risk of bias / quality assessment: Started');
    expect(screen.queryByText(/Pilot work/)).toBeNull();
  });

  it('shows a switch as Yes or No and a review type by its name', () => {
    const {rerender} = render(<ClashSides fieldKey="picots_enabled" theirs={false} mine />);
    expect(side('Theirs')).toHaveTextContent(/^TheirsNo$/);
    expect(side('Yours')).toHaveTextContent(/^YoursYes$/);
    rerender(<ClashSides fieldKey="review_type" theirs="diagnostic" mine={null} />);
    expect(side('Theirs')).toHaveTextContent('Diagnostic tests');
    expect(side('Yours')).toHaveTextContent('Empty');
  });

  it('strikes nothing and marks nothing as removed or added: both texts are valid', () => {
    const {container} = render(<ClashSides fieldKey="review_title" theirs="Their title" mine="My title" />);
    expect(container.querySelector('del, ins')).toBeNull();
    expect(container.innerHTML).not.toMatch(/line-through|destructive|success/);
    expect(container.textContent).toBe('TheirsTheir titleYoursMy title');
  });
});
