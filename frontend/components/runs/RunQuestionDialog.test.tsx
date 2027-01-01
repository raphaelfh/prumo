import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { RunQuestionDialog } from '@/components/runs/RunQuestionDialog';
import type { RunQuestion } from '@/lib/runs/runQuestions';

function Screen({ question }: { question: RunQuestion }) {
  const [open, setOpen] = useState<RunQuestion | null>(null);
  return (
    <>
      <button onClick={() => setOpen(question)}>Finish</button>
      <input aria-label="first empty" />
      <RunQuestionDialog question={open} onClose={() => setOpen(null)} />
    </>
  );
}

const ask = async (over: Partial<RunQuestion> = {}) => {
  const question: RunQuestion = { title: 'Finish?', lines: ['2 left'], confirmLabel: 'Keep them and finish', onConfirm: vi.fn(), ...over };
  render(<Screen question={question} />);
  await userEvent.click(screen.getByRole('button', { name: 'Finish' }));
  return question;
};

describe('RunQuestionDialog', () => {
  it('offers every way on, the primary one first, and the way back last', async () => {
    const other = vi.fn();
    await ask({ others: [{ label: 'Finish without them', onSelect: other }] });
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual(['Go back', 'Finish without them', 'Keep them and finish']);
    await userEvent.click(screen.getByRole('button', { name: 'Finish without them' }));
    expect(other).toHaveBeenCalledOnce();
  });

  it('a way on that shows a question leaves the focus there, not on the button it came from', async () => {
    await ask({ others: [{ label: 'Show it', shows: true, onSelect: () => screen.getByLabelText('first empty').focus() }] });
    await userEvent.click(screen.getByRole('button', { name: 'Show it' }));
    await waitFor(() => expect(screen.getByLabelText('first empty')).toHaveFocus());
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('with one way on, the other button says Cancel', async () => {
    await ask();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
  });
});
