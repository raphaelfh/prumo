import {describe, expect, it, vi} from 'vitest';
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {LastRecord} from '../LastRecord';

describe('LastRecord', () => {
  it('names the record and its answer; no Undo without onUndo', async () => {
    const onLookAgain = vi.fn();
    const {container} = render(<LastRecord record="Barros 2022" answer="exclude" onLookAgain={onLookAgain} />);

    expect(container).toHaveTextContent('Last article: Barros 2022. You: Exclude.');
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

  it('says the reason of a full-text answer; a long one is cut, the answer never', () => {
    const reason = 'Follow-up shorter than twelve months. '.repeat(13).trim();
    const {container} = render(<LastRecord record="Barros 2022" answer="exclude" reason={reason} onUndo={() => {}} />);

    expect(container).toHaveTextContent(`Last article: Barros 2022. You: Exclude, ${reason}.`);
    expect(screen.getByText(`${reason}.`)).toHaveClass('truncate');
    expect(screen.getByText('You: Exclude,')).toHaveClass('shrink-0');
    expect(screen.getByRole('button', {name: 'Undo'})).toHaveClass('shrink-0');
  });

  // jsdom has no layout: these pin the class contract.
  it('with wrap, an answer with its reason goes under a long name before it is cut', () => {
    render(<LastRecord record="A name as long as a title" answer="exclude" reason="Wrong outcome" wrap />);

    const name = screen.getByText(/A name as long as a title/);
    expect(name).toHaveClass('truncate', 'max-w-full');
    expect(name.parentElement).toHaveClass('flex-wrap');
  });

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
