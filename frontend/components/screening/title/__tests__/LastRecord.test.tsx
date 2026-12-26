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
});
