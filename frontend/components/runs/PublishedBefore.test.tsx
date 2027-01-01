import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { KeepAllPublished, PublishedBefore, PublishedBeforeProvider } from './PublishedBefore';
import { unkeptPublished } from '@/lib/runs/unkeptPublished';
import { RunEditabilityProvider } from './RunEditabilityContext';

const FIELD = { id: 'f', label: 'Study design', allowed_values: [{ value: 'coh', label: 'Cohort' }] };

function show({ before = { i_f: 'coh', i_g: 7, i_h: 'x' } as Record<string, unknown>, values = {} as Record<string, unknown>, stage = 'extract', viewer = false, busy = false } = {}) {
  const keep = vi.fn();
  render(
    <RunEditabilityProvider stage={stage} forceReadOnly={viewer}>
      <PublishedBeforeProvider value={{ before, unkept: unkeptPublished(before, (key) => key in values), values, keep, busy }}>
        <PublishedBefore instanceId="i" field={FIELD} />
        <KeepAllPublished />
      </PublishedBeforeProvider>
    </RunEditabilityProvider>,
  );
  return keep;
}
const line = () => screen.queryByTestId('published-before-i_f');
const keepOne = () => screen.queryByRole('button', { name: 'Keep the published answer: Study design' });
const keepAll = () => screen.queryByTestId('keep-all-published');

describe('PublishedBefore', () => {
  it('shows what was published in words and keeps it on a click', async () => {
    const keep = show();
    expect(line()).toHaveTextContent('Published before: Cohort');
    await userEvent.click(keepOne()!);
    expect(keep).toHaveBeenCalledExactlyOnceWith([{ instanceId: 'i', fieldId: 'f' }]);
  });

  it('goes away once the answer is the same, and only informs beside another answer', () => {
    show({ values: { i_f: 'coh' } });
    expect(line()).not.toBeInTheDocument();
  });

  it('never offers to replace an answer the reviewer gave', () => {
    show({ values: { i_f: 'rct' } });
    expect(line()).toBeInTheDocument();
    expect(keepOne()).not.toBeInTheDocument();
  });

  it('keeps every question still empty with one click, and counts them', async () => {
    const keep = show({ values: { i_g: 8 } });
    expect(keepAll()).toHaveTextContent('Keep all published answers (2)');
    await userEvent.click(keepAll()!);
    expect(keep).toHaveBeenCalledExactlyOnceWith([{ instanceId: 'i', fieldId: 'f' }, { instanceId: 'i', fieldId: 'h' }]);
  });

  it('leaves a question the person cleared out of "keep all", and keeps its own button', () => {
    show({ values: { i_f: '', i_g: 1, i_h: 'y' } });
    expect(keepAll()).not.toBeInTheDocument();
    expect(keepOne()).toBeInTheDocument();
  });

  it('offers nothing to keep when every question is answered', () => {
    show({ values: { i_f: 'rct', i_g: 1, i_h: 'y' } });
    expect(keepAll()).not.toBeInTheDocument();
  });

  it('a viewer reads it and can keep nothing', () => {
    show({ viewer: true });
    expect(line()).toBeInTheDocument();
    expect(keepOne()).not.toBeInTheDocument();
    expect(keepAll()).not.toBeInTheDocument();
  });

  it('waits while a save is running', () => {
    show({ busy: true });
    expect(keepOne()).toBeDisabled();
    expect(keepAll()).toBeDisabled();
  });

  it('is silent outside a reopened article', () => {
    render(<PublishedBefore instanceId="i" field={FIELD} />);
    expect(line()).not.toBeInTheDocument();
  });
});
