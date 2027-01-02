/**
 * ConsensusResolutionPanel — the thin container that wires the run aggregate
 * into the resolve-mode compare table. The row-level interactions live in
 * RunReviewerComparison.resolve.test; here we cover the canResolve fallback.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/copy', () => ({
  t: (_ns: string, key: string) => key,
  tn: (_ns: string, n: number, one: string, many: string) => (n === 1 ? one : many),
}));

import { ConsensusResolutionPanel } from '@/components/runs/ConsensusResolutionPanel';
import { RefusedAnswersProvider } from '@/components/runs/RefusedAnswer';
import type { ReviewerDecisionResponse } from '@/hooks/runs/types';
import { deriveConsensusResolution } from '@/lib/runs/reconciliation';
import type { ReviewerSummary } from '@/hooks/runs/useReviewerSummary';

const dec = (over: Partial<ReviewerDecisionResponse>): ReviewerDecisionResponse => ({
  id: over.id ?? 'dec-x',
  run_id: 'run-1',
  instance_id: over.instance_id ?? 'inst-1',
  field_id: over.field_id ?? 'field-1',
  reviewer_id: over.reviewer_id ?? 'user-a',
  decision: over.decision ?? 'edit',
  proposal_record_id: over.proposal_record_id ?? null,
  value: over.value ?? null,
  rationale: null,
  created_at: over.created_at ?? '2026-04-28T10:00:00Z',
});

const conflict = [
  dec({ id: 'dec-a', reviewer_id: 'user-a', value: { value: 'Yes' } }),
  dec({ id: 'dec-b', reviewer_id: 'user-b', value: { value: 'No' } }),
];

const summary: ReviewerSummary = {
  reviewers: ['user-a', 'user-b'],
  currentDecisions: new Map([['inst-1_field-1', conflict[1]]]),
  decisionsByCoord: new Map([['inst-1_field-1', conflict]]),
  divergentCoords: new Set(['inst-1_field-1']),
  filledCoords: new Set(['inst-1_field-1']),
  touchedCoords: new Set(['inst-1_field-1']),
  leftEmptyBy: new Map(),
};

const entityTypes = [
  {
    id: 'et1',
    label: 'Section',
    fields: [{ id: 'field-1', label: 'Outcome', field_type: 'text' }],
  },
];
const instances = [{ id: 'inst-1', entity_type_id: 'et1' }];

const resolution = deriveConsensusResolution({
  consensusDecisions: [],
  published: new Map(),
  divergentCoords: summary.divergentCoords,
  decisionCountByCoord: new Map([['inst-1_field-1', 2]]),
  requiredCoords: [],
});

const consensus = {
  resolution,
  resolving: false,
  dropped: { before: {}, coords: [], leftEmptyBy: new Map(), shown: 0 },
  drafts: { open: {}, typed: [], start: vi.fn(), change: vi.fn(), close: vi.fn(), clear: vi.fn() },
  onSelectExisting: vi.fn(),
  onManualOverride: vi.fn(),
};

const baseProps = {
  consensus,
  summary,
  entityTypes,
  instances,
  formValues: {},
  reviewerLabelById: { 'user-a': 'Alice', 'user-b': 'Bob' },
  reviewerAvatarById: { 'user-a': null, 'user-b': null },
  peersRevealed: true,
};

describe('ConsensusResolutionPanel', () => {
  it('canResolve=true renders the resolve filters and an adopt affordance', () => {
    const onSelectExisting = vi.fn();
    render(
      <ConsensusResolutionPanel
        {...baseProps}
        consensus={{ ...consensus, onSelectExisting }}
        canResolve
      />,
    );
    expect(screen.getByTestId('consensus-filters')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('consensus-accept-dec-a'));
    expect(onSelectExisting).toHaveBeenCalledWith({ instanceId: 'inst-1', fieldId: 'field-1' }, null, 'dec-a');
  });

  it('canResolve=false falls back to the read-only compare (no filters)', () => {
    render(
      <ConsensusResolutionPanel
        {...baseProps}
        canResolve={false}
      />,
    );
    expect(screen.queryByTestId('consensus-filters')).not.toBeInTheDocument();
    // Read-only compare surface is present.
    expect(screen.getByText('youLabel')).toBeInTheDocument();
  });

  it('beside the stored answer, a refused one reads as not saved', () => {
    render(
      <RefusedAnswersProvider value={{ 'inst-1_field-1': 'Maybe' }}>
        <ConsensusResolutionPanel {...baseProps} canResolve={false} formValues={{ 'inst-1_field-1': 'Yes' }} />
      </RefusedAnswersProvider>,
    );
    const mine = screen.getAllByRole('cell')[0];
    expect(mine).toHaveTextContent('Yes');
    expect(mine).toHaveTextContent('answerRefused');
  });

  it('forwards the aiTrace context into the resolve table (per-cell icon on linked cells)', () => {
    const linked = [
      dec({ id: 'dec-a', reviewer_id: 'user-a', proposal_record_id: 'p1', value: { value: 'Yes' } }),
      dec({ id: 'dec-b', reviewer_id: 'user-b', value: { value: 'No' } }),
    ];
    render(
      <ConsensusResolutionPanel
        {...baseProps}
        summary={{ ...summary, decisionsByCoord: new Map([['inst-1_field-1', linked]]) }}
        canResolve
        aiTrace={{
          articleId: 'a1',
          getHistory: async () => [],
          aiSuggestions: {},
          showPeerIdentity: true,
          currentUserId: 'user-a',
        }}
      />,
    );
    // user-a's linked cell gets the per-cell trace icon (aria-label = traceTitle key-echo).
    expect(screen.getByRole('button', { name: 'traceTitle' })).toBeInTheDocument();
  });

  it('passes aiTrace UNCONDITIONALLY: a non-resolver (canResolve=false) still sees the per-field icon (D2)', () => {
    // The core justification — a non-arbitrator / viewer at consensus lands on
    // the read-only compare, and must still see where a field's value came from.
    render(
      <ConsensusResolutionPanel
        {...baseProps}
        canResolve={false}
        aiTrace={{
          articleId: 'a1',
          getHistory: async () => [],
          aiSuggestions: { 'inst-1_field-1': { id: 'p1', status: 'pending' } as never },
          showPeerIdentity: true,
          currentUserId: 'user-a',
        }}
      />,
    );
    // No resolve chrome, but the per-field trace icon is present on the field row.
    expect(screen.queryByTestId('consensus-filters')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'fieldTraceAria' })).toBeInTheDocument();
  });

  describe('a caller with nothing to read yet', () => {
    const nobody: ReviewerSummary = {...summary, reviewers: [], currentDecisions: new Map(), decisionsByCoord: new Map(), divergentCoords: new Set()};
    const trace = (aiSuggestions: Record<string, never>) => ({articleId: 'a1', getHistory: async () => [], aiSuggestions, showPeerIdentity: false, currentUserId: 'viewer'});

    it('reads that the answers are being compared, and no empty table', () => {
      render(<ConsensusResolutionPanel {...baseProps} summary={nobody} canResolve={false} aiTrace={trace({})} />);
      expect(screen.getByText('waitForPublished')).toBeInTheDocument();
      expect(screen.queryByRole('table')).toBeNull();
    });

    it('keeps the questions the AI suggested something for', () => {
      render(<ConsensusResolutionPanel {...baseProps} summary={nobody} canResolve={false}
        aiTrace={trace({'inst-1_field-1': {id: 'p1', status: 'pending'} as never})} />);
      expect(screen.getByText('waitForPublished')).toBeInTheDocument();
      expect(screen.getByRole('button', {name: 'fieldTraceAria'})).toBeInTheDocument();
    });

    it('with an answer of their own, they read the table', () => {
      render(<ConsensusResolutionPanel {...baseProps} summary={nobody} formValues={{'inst-1_field-1': 'Yes'}} canResolve={false} aiTrace={trace({})} />);
      expect(screen.queryByText('waitForPublished')).toBeNull();
      expect(screen.getByRole('table')).toBeInTheDocument();
    });

    it('who settles the differences keeps the resolve table', () => {
      render(<ConsensusResolutionPanel {...baseProps} summary={nobody} canResolve aiTrace={trace({})} />);
      expect(screen.queryByText('waitForPublished')).toBeNull();
      expect(screen.getByTestId('consensus-filters')).toBeInTheDocument();
    });
  });
});
