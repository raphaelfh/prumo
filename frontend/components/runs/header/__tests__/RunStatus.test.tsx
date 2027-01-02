import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RunHeader } from '@/components/runs/header';
import { runs } from '@/lib/copy/runs';
import { makeRunHeaderValue } from './_headerTestUtils';
import type { RunHeaderValue } from '../RunHeaderContext';

const base = makeRunHeaderValue({
  role: 'reviewer',
  isBlind: true,
  progress: { completed: 3, total: 30 },
  reviewers: { count: 2, expected: 2, answered: null, unresolved: 0, toResolve: 0 },
});

function renderStatus(value: Partial<RunHeaderValue>, props?: { open?: boolean; onOpenChange?: (o: boolean) => void }) {
  return render(
    <RunHeader value={{ ...base, ...value }}>
      <RunHeader.Center>
        <RunHeader.RunStatus {...props} />
      </RunHeader.Center>
    </RunHeader>,
  );
}

describe('RunStatus chip', () => {
  it('shows the kind-aware current stage with the e2e testid', () => {
    renderStatus({ stage: 'extract' });
    const chip = screen.getByTestId('run-stage-current');
    expect(chip).toHaveTextContent(runs.stageExtract);
    expect(chip).toHaveAttribute('data-stage', 'extract');
  });
  it('keeps the stage label visible on the phone (never display:none by default), folding only at 40-64rem', () => {
    renderStatus({ stage: 'extract' });
    const cls = screen.getByText(runs.stageExtract).className.split(/\s+/);
    expect(cls).not.toContain('hidden');
    expect(cls).toEqual(expect.arrayContaining(['@[40rem]/headerbar:hidden', '@[64rem]/headerbar:inline']));
  });
  it('QA runs label the extract stage as Assessment', () => {
    renderStatus({ kind: 'qa', stage: 'extract' });
    expect(screen.getByTestId('run-stage-current')).toHaveTextContent(runs.stageAssessment);
  });
  it('pending is its own muted state, never Extraction', () => {
    renderStatus({ stage: null });
    const chip = screen.getByTestId('run-stage-current');
    expect(chip).toHaveTextContent(runs.stagePending);
    expect(chip).toHaveAttribute('data-stage', 'pending');
  });
  it('finalized reads Finalized (e2e text contract)', () => {
    renderStatus({ stage: 'finalized' });
    expect(screen.getByTestId('run-stage-current')).toHaveTextContent(runs.stageFinalized);
  });
});

describe('RunStatus chip figure', () => {
  const PROGRESS = { completed: 21, total: 33 };
  const READY = { count: 2, expected: 2, answered: null, unresolved: 0, toResolve: 0, ready: 2 };
  const chip = () => screen.getByTestId('run-stage-current');
  const classes = (text: string) => screen.getByText(text).className.split(/\s+/);

  it("shows a reviewer's required fields, hidden only from 40 to 64rem", () => {
    renderStatus({ progress: PROGRESS });
    const cls = classes('21 of 33');
    expect(cls).not.toContain('hidden');
    expect(cls).not.toContain('text-warning');
    expect(cls).toEqual(expect.arrayContaining(['@[40rem]/headerbar:hidden', '@[64rem]/headerbar:inline']));
    expect(chip()).toHaveAccessibleName('Status: Extraction, 21 of 33 required questions');
  });

  it('pads the digits, so the chip keeps its width while the form is filled', () => {
    renderStatus({ progress: { completed: 3, total: 33 } });
    expect(chip().textContent).toContain('\u20073 of 33');
    // The padding is visual: the name reads the plain number.
    expect(chip()).toHaveAccessibleName('Status: Extraction, 3 of 33 required questions');
  });

  it('shows an arbitrator the ready count, from 64rem, in place of the plain reviewer count', () => {
    renderStatus({ role: 'manager', reviewers: READY });
    expect(classes('2/2 finished')).toEqual(expect.arrayContaining(['hidden', '@[64rem]/headerbar:inline']));
    expect(chip()).toHaveAccessibleName('Status: Extraction, 2 of 2 reviewers finished');
  });

  it('shows an arbitrator in consensus what is left to resolve, in the warning tone', () => {
    renderStatus({ role: 'consensus', stage: 'consensus', isBlind: false, reviewers: { count: 2, expected: 2, answered: 2, unresolved: 4, toResolve: 4 } });
    expect(classes('4 to resolve')).toEqual(
      expect.arrayContaining(['hidden', '@[64rem]/headerbar:inline', 'text-warning']),
    );
    expect(chip()).toHaveAccessibleName('Status: Consensus, 4 to resolve, 2 of 2 reviewers answered');
  });

  it('puts the amber dot into words where no figure says it', () => {
    renderStatus({ role: 'manager', reviewers: { ...READY, unresolved: 4, toResolve: 4 } });
    expect(chip()).toHaveAccessibleName('Status: Extraction, 2 of 2 reviewers finished, 4 differ');
  });

  it('names only the stage when there is nothing else', () => {
    renderStatus({ role: 'viewer', reviewers: { count: 0, expected: 0, answered: null, unresolved: 0, toResolve: 0 } });
    expect(chip()).toHaveAccessibleName('Status: Extraction');
  });
});

describe('RunStatus dots', () => {
  it('sit inside the chip from 80rem, with two or more reviewers', () => {
    renderStatus({});
    const dots = screen.getByTestId('run-status-dots');
    expect(screen.getByTestId('run-stage-current')).toContainElement(dots);
    expect(dots.className.split(/\s+/)).toEqual(expect.arrayContaining(['hidden', '@[80rem]/headerbar:flex']));
  });

  it('are absent with one reviewer', () => {
    renderStatus({ reviewers: { count: 1, expected: 2, answered: null, unresolved: 0, toResolve: 0 } });
    expect(screen.queryByTestId('run-status-dots')).toBeNull();
  });

  it('add no second button', () => {
    renderStatus({ role: 'manager', reviewers: { count: 3, expected: 3, answered: null, unresolved: 1, toResolve: 1 } });
    expect(screen.getAllByRole('button')).toHaveLength(1);
  });

  it.each(['manager', 'consensus'] as const)('%s: the amber dot is in the chip, at every width', (role) => {
    renderStatus({ role, reviewers: { count: 2, expected: 2, answered: null, unresolved: 1, toResolve: 1 } });
    const dot = screen.getByTestId('run-status-divergent');
    expect(screen.getByTestId('run-stage-current')).toContainElement(dot);
    expect(dot.className).not.toMatch(/hidden/);
  });

  it.each(['reviewer', 'viewer', undefined] as const)('role %s: nothing about divergence, whatever the data says', (role) => {
    renderStatus({ role, reviewers: { count: 2, expected: 2, answered: null, unresolved: 3, toResolve: 3 } });
    expect(screen.queryByTestId('run-status-divergent')).toBeNull();
    expect(screen.getByTestId('run-stage-current')).not.toHaveAccessibleName(/differ|resolve/);
  });
});

describe('RunStatus popover', () => {
  it('opens from the chip: timeline + progress + reviewers + role', async () => {
    renderStatus({ stage: 'extract' });
    await userEvent.click(screen.getByTestId('run-stage-current'));
    const pop = await screen.findByTestId('run-status-popover');
    expect(pop).toHaveTextContent(runs.stageExplainExtract);
    expect(pop).toHaveTextContent('3 of 30 required questions');
    expect(pop).toHaveTextContent('Your role: Reviewer · blind');
  });
  it('arbitrator voice + divergence View for managers', async () => {
    const onJump = vi.fn();
    renderStatus({ role: 'manager', isBlind: false, reviewers: { count: 2, expected: 2, answered: null, unresolved: 3, toResolve: 3 }, onJumpToDivergence: onJump });
    await userEvent.click(screen.getByTestId('run-stage-current'));
    const pop = await screen.findByTestId('run-status-popover');
    expect(pop).toHaveTextContent(runs.stageExplainExtractArbiter);
    await userEvent.click(screen.getByRole('button', { name: runs.statusViewDivergence }));
    expect(onJump).toHaveBeenCalledOnce();
  });
  it('reviewers never see divergence rows or the amber dot', async () => {
    renderStatus({ role: 'reviewer', reviewers: { count: 2, expected: 2, answered: null, unresolved: 3, toResolve: 3 } });
    expect(screen.queryByTestId('run-status-divergent')).toBeNull();
    await userEvent.click(screen.getByTestId('run-stage-current'));
    const pop = await screen.findByTestId('run-status-popover');
    expect(pop).not.toHaveTextContent(/\d differ/);
  });
  it('hides the progress row when there is no per-field completeness (QA)', async () => {
    renderStatus({ kind: 'qa', progress: { completed: 0, total: 0 } });
    await userEvent.click(screen.getByTestId('run-stage-current'));
    expect(await screen.findByTestId('run-status-popover')).not.toHaveTextContent('required fields');
  });
  it('ready hint renders when provided', async () => {
    renderStatus({ reviewers: { count: 2, expected: 2, answered: null, unresolved: 0, toResolve: 0, ready: 1 } });
    await userEvent.click(screen.getByTestId('run-stage-current'));
    expect(await screen.findByTestId('run-status-popover')).toHaveTextContent('1 of 2 reviewers finished');
  });
  it('counts who answered among those the article waits for, once the server tells it', async () => {
    const { unmount } = renderStatus({ stage: 'consensus', isBlind: false, reviewers: { count: 2, expected: 2, answered: 1, unresolved: 0, toResolve: 0 } });
    expect(screen.getByTestId('run-stage-current')).toHaveAccessibleName('Status: Consensus, 1 of 2 reviewers answered');
    await userEvent.click(screen.getByTestId('run-stage-current'));
    expect(await screen.findByTestId('run-status-popover')).toHaveTextContent('1 of 2 reviewers answered');
    unmount();
    renderStatus({ stage: 'consensus', reviewers: { count: 1, expected: 2, answered: null, unresolved: 0, toResolve: 0 } });
    expect(screen.getByTestId('run-stage-current')).toHaveAccessibleName('Status: Consensus');
    await userEvent.click(screen.getByTestId('run-stage-current'));
    expect(await screen.findByTestId('run-status-popover')).not.toHaveTextContent(/of 2/);
  });
  it('tells a viewer what they wait for, and nothing about answering', async () => {
    renderStatus({ role: 'viewer', progress: { completed: 0, total: 0 }, reviewers: { count: 0, expected: 2, answered: null, unresolved: 0, toResolve: 0 } });
    await userEvent.click(screen.getByTestId('run-stage-current'));
    const pop = await screen.findByTestId('run-status-popover');
    expect(pop).toHaveTextContent(runs.stageExplainExtractViewer);
    expect(pop).toHaveTextContent('Your role: Viewer');
    expect(pop).not.toHaveTextContent(/blind|on your own|other reviewers/i);
  });
  it('blind reveal + explainer live in the popover when canReveal', async () => {
    const onReveal = vi.fn();
    renderStatus({ role: 'manager', isBlind: true, canReveal: true, onReveal });
    await userEvent.click(screen.getByTestId('run-stage-current'));
    expect(await screen.findByTestId('run-status-popover')).toHaveTextContent(runs.blindExplainer);
    await userEvent.click(await screen.findByRole('button', { name: runs.reveal }));
    expect(onReveal).toHaveBeenCalledOnce();
  });
  it('revision note renders when isRevision', async () => {
    renderStatus({ isRevision: true });
    await userEvent.click(screen.getByTestId('run-stage-current'));
    expect(await screen.findByTestId('run-status-popover')).toHaveTextContent(runs.statusRevisionNote);
  });
  it('finalized explainer bridges to the published banner vocabulary', async () => {
    renderStatus({ stage: 'finalized' });
    await userEvent.click(screen.getByTestId('run-stage-current'));
    expect(await screen.findByTestId('run-status-popover')).toHaveTextContent(runs.stageExplainFinalized);
  });
  it('controlled mode: open prop drives visibility, changes route through onOpenChange', async () => {
    const onOpenChange = vi.fn();
    renderStatus({}, { open: true, onOpenChange });
    expect(await screen.findByTestId('run-status-popover')).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});

it('somebody who works alone reads nothing about consensus or the others', async () => {
  renderStatus({ role: 'manager', alone: true, isBlind: true, canReveal: true, reviewers: { count: 1, expected: 1, answered: null, unresolved: 0, toResolve: 0 } });
  await userEvent.click(screen.getByTestId('run-stage-current'));
  expect(screen.getByText(runs.stageExplainExtractAlone)).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/consensus|compare|reviewer/i);
});
