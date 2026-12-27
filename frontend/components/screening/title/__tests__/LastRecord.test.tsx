import {describe, expect, it, vi} from 'vitest';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {LastRecord} from '../LastRecord';

describe('LastRecord', () => {
  it('names the record and its answer; no Undo without onUndo', async () => {
    const onLookAgain = vi.fn();
    const {container} = render(<LastRecord record="Barros 2022" answer="exclude" onLookAgain={onLookAgain} />);

    expect(container).toHaveTextContent('Last record: Barros 2022. You: Exclude.');
    expect(container.querySelector('svg')).toHaveClass('text-answer-exclude');
    expect(screen.queryByRole('button', {name: 'Undo'})).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: 'Look again'}));
    expect(onLookAgain).toHaveBeenCalledOnce();
  });

  it('offers Undo when the answer can be taken back', async () => {
    const onUndo = vi.fn();
    render(<LastRecord record="Barros 2022" answer="include" onLookAgain={() => {}} onUndo={onUndo} />);

    await userEvent.click(screen.getByRole('button', {name: 'Undo'}));

    expect(onUndo).toHaveBeenCalledOnce();
  });

  // jsdom has no layout: these pin the class contract.
  it('stays on one line in the bar; with wrap both buttons go under the name together', () => {
    const props = {record: 'Barros 2022', answer: 'include', onLookAgain: () => {}, onUndo: () => {}} as const;
    const {container, rerender} = render(<LastRecord {...props} />);
    expect(container.firstChild).not.toHaveClass('flex-wrap');

    rerender(<LastRecord {...props} wrap />);

    expect(container.firstChild).toHaveClass('flex-wrap');
    const buttons = screen.getByRole('button', {name: 'Undo'}).parentElement;
    expect(buttons).toContainElement(screen.getByRole('button', {name: 'Look again'}));
    expect(buttons).toHaveClass('shrink-0');
  });
});
