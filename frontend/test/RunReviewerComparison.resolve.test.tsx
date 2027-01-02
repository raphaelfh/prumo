/**
 * RunReviewerComparison — resolve mode (consensus stage). Read-only mode stays
 * covered by its usage in the extract/assess screens; here we exercise the
 * resolution surface: filter chips, adopt, typed override, resolved summary,
 * provenance gating, and the disabled state.
 */
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/copy', () => ({ t: (_ns: string, key: string) => key,
  tn: (_ns: string, n: number, one: string, many: string) => (n === 1 ? one : many),
}));

import type { ConsensusTraceContext } from '@/components/runs/RunReviewerComparison';
import { deriveConsensusResolution } from '@/lib/runs/reconciliation';

import { ComparisonWithDrafts, type Resolution } from './helpers/comparisonWithDrafts';
import type { ReviewerDecisionResponse } from '@/hooks/runs/types';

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

const entityTypes = [
  {
    id: 'et1',
    label: 'Section',
    fields: [{ id: 'field-1', label: 'Outcome', field_type: 'text' }],
  },
];
const instances = [{ id: 'inst-1', entity_type_id: 'et1' }];
const COORD = { instanceId: 'inst-1', fieldId: 'field-1' };

// A conflict on inst-1_field-1 (two distinct reviewer values).
const conflictDecisions = [
  dec({ id: 'dec-a', reviewer_id: 'user-a', value: { value: 'Yes' } }),
  dec({ id: 'dec-b', reviewer_id: 'user-b', value: { value: 'No' } }),
];
const decisionsByCoord = new Map<string, ReviewerDecisionResponse[]>([
  ['inst-1_field-1', conflictDecisions],
]);
const reviewerLabelById = { 'user-a': 'Alice', 'user-b': 'Bob' };
const reviewerAvatarById = { 'user-a': null, 'user-b': null };

function buildResolution(
  over: Partial<Resolution> & {
    consensusDecisions?: Parameters<typeof deriveConsensusResolution>[0]['consensusDecisions'];
    divergentCoords?: ReadonlySet<string>;
    decisionCount?: number;
    publishedValue?: unknown;
  } = {},
): Resolution {
  const view = deriveConsensusResolution({
    consensusDecisions: over.consensusDecisions ?? [],
    published: new Map([['inst-1_field-1', over.publishedValue]]),
    divergentCoords: over.divergentCoords ?? new Set(['inst-1_field-1']),
    decisionCountByCoord: new Map([['inst-1_field-1', over.decisionCount ?? 2]]),
    requiredCoords: [],
  });
  return {
    view,
    disabled: over.disabled ?? false,
    peersRevealed: over.peersRevealed ?? true,
    onSelectExisting: over.onSelectExisting ?? vi.fn(),
    onManualOverride: over.onManualOverride ?? vi.fn(),
  };
}

const renderResolve = (resolution: Resolution, aiTrace?: ConsensusTraceContext) =>
  render(
    <ComparisonWithDrafts
      decisionsByCoord={decisionsByCoord}
      entityTypes={entityTypes}
      instances={instances}
      formValues={{}}
      finalized={false}
      currentUserId="me"
      reviewerLabelById={reviewerLabelById}
      reviewerAvatarById={reviewerAvatarById}
      resolution={resolution}
      aiTrace={aiTrace}
    />,
  );

describe('RunReviewerComparison — read-only mode (regression)', () => {
  it('renders the You column and no filter chips', () => {
    render(
      <ComparisonWithDrafts
        decisionsByCoord={decisionsByCoord}
        entityTypes={entityTypes}
        instances={instances}
        formValues={{ 'inst-1_field-1': { value: 'Maybe' } }}
        finalized={false}
        currentUserId="me"
        reviewerLabelById={reviewerLabelById}
        reviewerAvatarById={reviewerAvatarById}
      />,
    );
    expect(screen.getByText('youLabel')).toBeInTheDocument();
    expect(screen.queryByTestId('consensus-filters')).not.toBeInTheDocument();
  });
});

describe('RunReviewerComparison — the caller in read-only mode', () => {
  it('is the You column only, never one more reviewer', () => {
    render(
      <ComparisonWithDrafts
        decisionsByCoord={decisionsByCoord}
        entityTypes={entityTypes}
        instances={instances}
        formValues={{}}
        finalized={false}
        currentUserId="user-a"
        reviewerLabelById={reviewerLabelById}
        reviewerAvatarById={reviewerAvatarById}
      />,
    );
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['fieldLabel', 'youLabel', reviewerLabelById['user-b']]);
  });
});

describe('RunReviewerComparison — resolve mode', () => {
  it('each cell names its column itself: a narrow pane stacks them without the head', () => {
    renderResolve(buildResolution());
    expect(screen.getAllByRole('cell').map((cell) => cell.getAttribute('data-label'))).toEqual(['Alice', 'Bob', 'consensusColumnLabel']);
  });

  it('hides You, shows the Consensus column and defaults to Needs attention', () => {
    renderResolve(buildResolution());
    expect(screen.queryByText('youLabel')).not.toBeInTheDocument();
    expect(screen.getByText('consensusColumnLabel')).toBeInTheDocument();
    expect(screen.getByTestId('consensus-filter-attention')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // The conflict row is visible under the default attention filter.
    expect(screen.getByTestId('consensus-coord-inst-1_field-1')).toBeInTheDocument();
  });

  it('an answer by one person is not something to settle: it has its own filter', () => {
    renderResolve(buildResolution({ divergentCoords: new Set(), decisionCount: 1 }));
    expect(screen.getByTestId('consensus-filter-attention')).toHaveTextContent('0');
    expect(screen.queryByTestId('consensus-coord-inst-1_field-1')).not.toBeInTheDocument();
    const single = screen.getByTestId('consensus-filter-single');
    expect(single).toHaveTextContent('1');
    fireEvent.click(single);
    expect(screen.getByTestId('consensus-coord-inst-1_field-1')).toBeInTheDocument();
  });

  it('never shows an id where a name is not known yet', () => {
    render(
      <ComparisonWithDrafts
        decisionsByCoord={decisionsByCoord}
        entityTypes={entityTypes}
        instances={instances}
        formValues={{}}
        finalized={false}
        currentUserId="me"
        reviewerLabelById={{}}
        reviewerAvatarById={{}}
        resolution={buildResolution()}
      />,
    );
    expect(screen.getAllByText('reviewerUnnamed')).toHaveLength(2);
    expect(screen.queryByText(/user-a/)).not.toBeInTheDocument();
  });

  it('adopt calls onSelectExisting with the chosen decision id', () => {
    const onSelectExisting = vi.fn();
    renderResolve(buildResolution({ onSelectExisting }));
    fireEvent.click(screen.getByTestId('consensus-accept-dec-a'));
    expect(onSelectExisting).toHaveBeenCalledWith(COORD, null, 'dec-a');
  });

  it('override expands the typed editor and publishes value + rationale', () => {
    const onManualOverride = vi.fn();
    renderResolve(buildResolution({ onManualOverride }));
    fireEvent.click(screen.getByTestId('consensus-override-toggle-inst-1_field-1'));
    const editor = screen.getByTestId('consensus-override-inst-1_field-1');
    expect(editor).toBeInTheDocument();
    // First textbox = value editor, second = rationale.
    const textboxes = screen.getAllByRole('textbox');
    fireEvent.change(textboxes[0], { target: { value: 'Maybe' } });
    fireEvent.change(textboxes[1], { target: { value: 'tie-break' } });
    fireEvent.click(screen.getByTestId('consensus-override-submit-inst-1_field-1'));
    expect(onManualOverride).toHaveBeenCalledWith(COORD, null, { value: 'Maybe', rationale: 'tie-break' }, expect.any(Function));
  });

  it('the editor and its text stay until the answer is stored', () => {
    const onManualOverride = vi.fn();
    renderResolve(buildResolution({ onManualOverride }));
    fireEvent.click(screen.getByTestId('consensus-override-toggle-inst-1_field-1'));
    fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'Maybe' } });
    fireEvent.click(screen.getByTestId('consensus-override-submit-inst-1_field-1'));
    expect(screen.getAllByRole('textbox')[0]).toHaveValue('Maybe');
    act(() => onManualOverride.mock.calls[0][3]());
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('a row somebody writes in stays on screen under every tab', () => {
    renderResolve(buildResolution());
    fireEvent.click(screen.getByTestId('consensus-override-toggle-inst-1_field-1'));
    fireEvent.click(screen.getByTestId('consensus-filter-resolved'));
    expect(screen.queryByTestId('consensus-coord-inst-1_field-1')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('consensus-filter-attention'));
    fireEvent.change(screen.getAllByRole('textbox')[1], { target: { value: 'Reads table 2' } });
    fireEvent.click(screen.getByTestId('consensus-filter-resolved'));
    expect(screen.getAllByRole('textbox')[1]).toHaveValue('Reads table 2');
  });

  const settledBy = (id: string, over: { mode?: string; rationale?: string } = {}) => [{
    id, instance_id: 'inst-1', field_id: 'field-1', created_at: '2026-04-28T11:00:00Z',
    mode: 'select_existing', selected_decision_id: 'dec-a', rationale: null, ...over,
  }];

  it('changing a settled question sends the decision the table shows, and ends when another one takes its place', () => {
    const onSelectExisting = vi.fn();
    const at = (id: string) => (
      <ComparisonWithDrafts
        decisionsByCoord={decisionsByCoord} entityTypes={entityTypes} instances={instances} formValues={{}}
        finalized={false} currentUserId="me" reviewerLabelById={reviewerLabelById} reviewerAvatarById={reviewerAvatarById}
        resolution={buildResolution({ onSelectExisting, consensusDecisions: settledBy(id), publishedValue: { value: 'Yes' } })}
      />
    );
    const { rerender } = render(at('cons-1'));
    fireEvent.click(screen.getByTestId('consensus-filter-resolved'));
    fireEvent.click(screen.getByTestId('consensus-change-inst-1_field-1'));
    fireEvent.click(screen.getByTestId('consensus-accept-dec-b'));
    expect(onSelectExisting).toHaveBeenCalledWith(COORD, 'cons-1', 'dec-b');
    rerender(at('cons-2'));
    expect(screen.queryByTestId('consensus-accept-dec-b')).not.toBeInTheDocument();
    expect(screen.getByTestId('consensus-resolved-inst-1_field-1')).toBeInTheDocument();
  });

  it.each([
    ['its old answer, to be changed', 'cons-1', 'consensus-change-inst-1_field-1'],
    ['an empty one', null, 'consensus-override-toggle-inst-1_field-1'],
  ])('an editor holding %s closes once another answer settles the question; the text of the person stays', (_what, before, opener) => {
    const at = (decisions: ReturnType<typeof settledBy>) => (
      <ComparisonWithDrafts
        decisionsByCoord={decisionsByCoord} entityTypes={entityTypes} instances={instances} formValues={{}}
        finalized={false} currentUserId="me" reviewerLabelById={reviewerLabelById} reviewerAvatarById={reviewerAvatarById}
        resolution={buildResolution({ consensusDecisions: decisions, publishedValue: decisions.length ? { value: 'Yes' } : undefined })}
      />
    );
    const first = at(before ? settledBy(before, { mode: 'manual_override' }) : []);
    const { rerender } = render(first);
    fireEvent.click(screen.getByTestId('consensus-filter-all'));
    fireEvent.click(screen.getByTestId(opener));
    expect(screen.getAllByRole('textbox')).toHaveLength(2);
    rerender(at(settledBy('cons-2')));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();

    rerender(first);
    fireEvent.change(screen.getAllByRole('textbox')[1], { target: { value: 'Reads table 2' } });
    rerender(at(settledBy('cons-2')));
    expect(screen.getAllByRole('textbox')[1]).toHaveValue('Reads table 2');
  });

  it('the rationale of a settled question is read without a pointer', () => {
    renderResolve(buildResolution({ consensusDecisions: settledBy('cons-1', { mode: 'manual_override', rationale: 'Reads table 2' }) }));
    fireEvent.click(screen.getByTestId('consensus-filter-resolved'));
    expect(screen.getByTestId('consensus-resolved-inst-1_field-1')).toHaveTextContent('resolvedRationale');
  });

  it('a resolved row shows the published value + reviewer provenance when peersRevealed', () => {
    renderResolve(
      buildResolution({
        peersRevealed: true,
        publishedValue: { value: 'Yes' },
        consensusDecisions: [
          {
            id: 'cons-1',
            instance_id: 'inst-1',
            field_id: 'field-1',
            created_at: '2026-04-28T11:00:00Z',
            mode: 'select_existing',
            selected_decision_id: 'dec-a',
            rationale: null,
          },
        ],
      }),
    );
    // Switch to the resolved filter to see it.
    fireEvent.click(screen.getByTestId('consensus-filter-resolved'));
    const cell = screen.getByTestId('consensus-resolved-inst-1_field-1');
    expect(cell).toHaveTextContent('Yes');
    expect(cell).toHaveTextContent('resolvedFromReviewer');
  });

  it('resolved provenance falls back to custom when peers are not revealed', () => {
    renderResolve(
      buildResolution({
        peersRevealed: false,
        publishedValue: { value: 'Yes' },
        consensusDecisions: [
          {
            id: 'cons-1',
            instance_id: 'inst-1',
            field_id: 'field-1',
            created_at: '2026-04-28T11:00:00Z',
            mode: 'select_existing',
            selected_decision_id: 'dec-a',
            rationale: null,
          },
        ],
      }),
    );
    fireEvent.click(screen.getByTestId('consensus-filter-resolved'));
    const cell = screen.getByTestId('consensus-resolved-inst-1_field-1');
    expect(cell).toHaveTextContent('resolvedCustom');
    expect(cell).not.toHaveTextContent('resolvedFromReviewer');
  });

  it('filter chips switch the row set; empty attention shows nothingToReconcile', () => {
    renderResolve(
      buildResolution({
        publishedValue: { value: 'Yes' },
        consensusDecisions: [
          {
            id: 'cons-1',
            instance_id: 'inst-1',
            field_id: 'field-1',
            created_at: '2026-04-28T11:00:00Z',
            mode: 'manual_override',
            rationale: null,
          },
        ],
      }),
    );
    // The only coord is resolved ⇒ attention is empty.
    expect(screen.getByTestId('consensus-nothing')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('consensus-filter-resolved'));
    expect(screen.getByTestId('consensus-resolved-inst-1_field-1')).toBeInTheDocument();
  });

  it('changing a resolved number starts from its own unit, not the default one', () => {
    render(
      <ComparisonWithDrafts
        decisionsByCoord={decisionsByCoord}
        entityTypes={[{ id: 'et1', label: 'Section', fields: [
          { id: 'field-1', label: 'Outcome', field_type: 'number', allowed_units: ['people', 'thousands'] },
        ] }]}
        instances={instances}
        formValues={{}}
        finalized={false}
        currentUserId="me"
        reviewerLabelById={reviewerLabelById}
        reviewerAvatarById={reviewerAvatarById}
        resolution={buildResolution({
          publishedValue: { value: 15.48, unit: 'thousands' },
          consensusDecisions: [{
            id: 'cons-1', instance_id: 'inst-1', field_id: 'field-1', created_at: '2026-04-28T11:00:00Z',
            mode: 'manual_override', rationale: null,
          }],
        })}
      />,
    );
    fireEvent.click(screen.getByTestId('consensus-filter-resolved'));
    fireEvent.click(screen.getByTestId('consensus-change-inst-1_field-1'));
    expect(screen.getByRole('spinbutton')).toHaveValue(15.48);
    expect(screen.getByRole('combobox')).toHaveTextContent('thousands');
  });

  it('with no reviewer value and nothing resolved, the empty state points at Reopen, not Publish', () => {
    // Nothing to publish: approve-finalize would reject, so "use Approve &
    // finalize" sends the arbitrator into a dead click. Resolve mode is
    // arbitrator-only, and every arbitrator has a Reopen action in More.
    render(
      <ComparisonWithDrafts
        decisionsByCoord={new Map()}
        entityTypes={entityTypes}
        instances={instances}
        formValues={{}}
        finalized={false}
        currentUserId="me"
        reviewerLabelById={{}}
        reviewerAvatarById={{}}
        resolution={buildResolution({ divergentCoords: new Set() })}
      />,
    );
    const empty = screen.getByTestId('consensus-nothing');
    expect(empty).toHaveTextContent('approveNothingRecorded');
    expect(empty).not.toHaveTextContent('nothingToReconcile');
  });

  it('an untouched optional field is neutral under All — never mislabeled Agreed', () => {
    // Add a second field with no decision and not required ⇒ no status entry.
    const entityTypesTwoFields = [
      {
        id: 'et1',
        label: 'Section',
        fields: [
          { id: 'field-1', label: 'Outcome', field_type: 'text' },
          { id: 'field-2', label: 'Optional note', field_type: 'text' },
        ],
      },
    ];
    render(
      <ComparisonWithDrafts
        decisionsByCoord={decisionsByCoord}
        entityTypes={entityTypesTwoFields}
        instances={instances}
        formValues={{}}
        finalized={false}
        currentUserId="me"
        reviewerLabelById={reviewerLabelById}
        reviewerAvatarById={reviewerAvatarById}
        resolution={buildResolution()}
      />,
    );
    fireEvent.click(screen.getByTestId('consensus-filter-all'));
    const optionalRow = screen.getByTestId('consensus-coord-inst-1_field-2');
    // Neutral dash, not the "Agreed" status label, and no override affordance.
    expect(optionalRow).toHaveTextContent('—');
    expect(optionalRow).not.toHaveTextContent('statusAgreed');
    expect(
      screen.queryByTestId('consensus-override-toggle-inst-1_field-2'),
    ).not.toBeInTheDocument();
  });

  it('disabled=true disables adopt and override affordances', () => {
    renderResolve(buildResolution({ disabled: true }));
    expect(screen.getByTestId('consensus-accept-dec-a')).toBeDisabled();
    expect(
      screen.getByTestId('consensus-override-toggle-inst-1_field-1'),
    ).toBeDisabled();
  });
});

describe('RunReviewerComparison — published before, not in this version', () => {
  const dropped = (shown: number, coords = [{ instanceId: 'inst-1', fieldId: 'field-1' }]) =>
    ({ before: { 'inst-1_field-1': 'Old answer' }, coords, leftEmptyBy: new Map([['inst-1_field-1', ['user-a']]]), shown });
  const nothingAnswered = { divergentCoords: new Set<string>(), decisionCount: 0 };
  const table = (resolution: Resolution) => (
    <ComparisonWithDrafts
      decisionsByCoord={new Map()}
      entityTypes={entityTypes}
      instances={instances}
      formValues={{}}
      finalized={false}
      currentUserId="me"
      reviewerLabelById={reviewerLabelById}
      reviewerAvatarById={reviewerAvatarById}
      resolution={resolution}
    />
  );

  it('has its own filter with the count, which the publish question opens on the first one', () => {
    const resolution = { ...buildResolution(nothingAnswered), dropped: dropped(0) };
    const { rerender } = render(table(resolution));
    expect(screen.getByTestId('consensus-filter-dropped')).toHaveTextContent('filterDropped· 1');
    expect(screen.queryByTestId('consensus-coord-inst-1_field-1')).not.toBeInTheDocument();
    rerender(table({ ...resolution, dropped: dropped(1) }));
    expect(screen.getByTestId('consensus-filter-dropped')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('consensus-coord-inst-1_field-1')).toHaveFocus();
  });

  it('says which reviewer left it empty, once the reviewers are revealed', () => {
    const said = (peersRevealed: boolean) => {
      const { unmount } = render(table({ ...buildResolution(nothingAnswered), peersRevealed, dropped: dropped(0) }));
      fireEvent.click(screen.getByTestId('consensus-filter-dropped'));
      const cells = within(screen.getByTestId('consensus-coord-inst-1_field-1')).queryAllByText('leftEmptyBy').length;
      unmount();
      return cells;
    };
    expect(said(false)).toBe(0);
    expect(said(true)).toBe(1);
  });

  it('puts the published answer back with one click, and the filter goes with the last one', () => {
    const onManualOverride = vi.fn();
    const resolution = { ...buildResolution({ ...nothingAnswered, onManualOverride }), dropped: dropped(0) };
    const { rerender } = render(table(resolution));
    fireEvent.click(screen.getByTestId('consensus-filter-dropped'));
    fireEvent.click(screen.getByRole('button', { name: 'putBackAria' }));
    expect(onManualOverride).toHaveBeenCalledExactlyOnceWith(COORD, null, { value: 'Old answer', rationale: 'putBackRationale' });
    rerender(table({ ...resolution, dropped: dropped(0, []) }));
    expect(screen.queryByTestId('consensus-filter-dropped')).not.toBeInTheDocument();
    expect(screen.getByTestId('consensus-filter-attention')).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('RunReviewerComparison — per-cell AI trace (D1/D4)', () => {
  // Keyed by coordKey (lib/runs/coord).
  const traceWithSuggestion: ConsensusTraceContext = {
    articleId: 'a1',
    getHistory: async () => [],
    aiSuggestions: {
      'inst-1_field-1': { id: 'p1', status: 'pending' } as never,
    },
    showPeerIdentity: true,
    currentUserId: 'user-a',
  };
  const trace = (over: Partial<ConsensusTraceContext>): ConsensusTraceContext => ({
    ...traceWithSuggestion,
    ...over,
  });

  const renderWith = (
    decisions: ReviewerDecisionResponse[],
    resolution: Resolution,
    aiTrace?: ConsensusTraceContext,
  ) =>
    render(
      <ComparisonWithDrafts
        decisionsByCoord={new Map([['inst-1_field-1', decisions]])}
        entityTypes={entityTypes}
        instances={instances}
        formValues={{}}
        finalized={false}
        currentUserId="me"
        reviewerLabelById={reviewerLabelById}
        reviewerAvatarById={reviewerAvatarById}
        resolution={resolution}
        aiTrace={aiTrace}
      />,
    );

  it('renders the per-cell trace icon on linked reviewer cells — including AGREED rows', () => {
    // Both reviewers adopted the same AI basis with the same value: agreed.
    renderWith(
      [
        dec({ id: 'dec-a', reviewer_id: 'user-a', proposal_record_id: 'p1', value: { value: 'Yes' } }),
        dec({ id: 'dec-b', reviewer_id: 'user-b', proposal_record_id: 'p1', value: { value: 'Yes' } }),
      ],
      buildResolution({ divergentCoords: new Set() }),
      traceWithSuggestion,
    );
    // Agreed rows hide under the default attention filter — show All first.
    fireEvent.click(screen.getByTestId('consensus-filter-all'));
    // Two per-cell (ReviewerAITrace) icons; the per-field icon uses a distinct
    // aria-label (fieldTraceAria), so the traceTitle count stays at 2.
    expect(screen.getAllByRole('button', { name: 'traceTitle' })).toHaveLength(2);
  });

  it('Manual chip only when the coord verifiably has no AI suggestion', () => {
    renderWith(
      [
        dec({ id: 'dec-a', reviewer_id: 'user-a', proposal_record_id: 'p1', value: { value: 'Yes' } }),
        dec({ id: 'dec-b', reviewer_id: 'user-b', proposal_record_id: null, value: { value: 'No' } }),
      ],
      buildResolution({}),
      trace({ aiSuggestions: {} }),
    );
    expect(screen.getAllByRole('button', { name: 'traceTitle' })).toHaveLength(1);
    expect(screen.getByText('traceManualChip')).toBeInTheDocument();
  });

  it('renders neither icon nor chip for unlinked cells when the AI signal is unavailable', () => {
    renderWith(
      [
        dec({ id: 'dec-a', reviewer_id: 'user-a', proposal_record_id: null, value: { value: 'Yes' } }),
        dec({ id: 'dec-b', reviewer_id: 'user-b', proposal_record_id: null, value: { value: 'No' } }),
      ],
      buildResolution({}),
      trace({ aiSuggestions: null }),
    );
    expect(screen.queryByRole('button', { name: 'traceTitle' })).not.toBeInTheDocument();
    expect(screen.queryByText('traceManualChip')).not.toBeInTheDocument();
  });

  it('keeps the Consensus column free of trace affordances (manual_override → Custom, no chip)', () => {
    renderWith(
      [
        dec({ id: 'dec-a', reviewer_id: 'user-a', proposal_record_id: 'p1', value: { value: 'Yes' } }),
        dec({ id: 'dec-b', reviewer_id: 'user-b', proposal_record_id: 'p2', value: { value: 'No' } }),
      ],
      buildResolution({
        publishedValue: { value: 'Arbitrated' },
        consensusDecisions: [
          {
            id: 'cons-1',
            instance_id: 'inst-1',
            field_id: 'field-1',
            created_at: '2026-07-04T00:00:00Z',
            mode: 'manual_override',
          },
        ],
      }),
      traceWithSuggestion,
    );
    // Resolved rows hide under the default attention filter.
    fireEvent.click(screen.getByTestId('consensus-filter-resolved'));
    const consensusCell = screen.getByTestId('consensus-resolved-inst-1_field-1');
    expect(
      within(consensusCell).queryByRole('button', { name: 'traceTitle' }),
    ).not.toBeInTheDocument();
    expect(within(consensusCell).queryByText('traceManualChip')).not.toBeInTheDocument();
  });

  it('renders no trace anywhere when no aiTrace context is passed', () => {
    renderWith(
      [
        dec({ id: 'dec-a', reviewer_id: 'user-a', proposal_record_id: 'p1', value: { value: 'Yes' } }),
        dec({ id: 'dec-b', reviewer_id: 'user-b', proposal_record_id: 'p2', value: { value: 'No' } }),
      ],
      buildResolution({}),
    );
    expect(screen.queryByRole('button', { name: 'traceTitle' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'fieldTraceAria' })).not.toBeInTheDocument();
  });
});

describe('RunReviewerComparison — per-field AI trace (D1/D2)', () => {
  const aiTrace: ConsensusTraceContext = {
    articleId: 'a1',
    getHistory: async () => [],
    aiSuggestions: { 'inst-1_field-1': { id: 'p1', status: 'pending' } as never },
    showPeerIdentity: true,
    currentUserId: 'user-a',
  };

  it('renders the per-field icon in the READ-ONLY branch (non-resolver at consensus)', () => {
    // No `resolution` ⇒ read-only branch. aiTrace present ⇒ the field-label row
    // still shows the AI trace — the feature's core justification.
    render(
      <ComparisonWithDrafts
        decisionsByCoord={decisionsByCoord}
        entityTypes={entityTypes}
        instances={instances}
        formValues={{}}
        finalized={false}
        currentUserId="me"
        reviewerLabelById={reviewerLabelById}
        reviewerAvatarById={reviewerAvatarById}
        aiTrace={aiTrace}
      />,
    );
    expect(screen.getByRole('button', { name: 'fieldTraceAria' })).toBeInTheDocument();
  });

  it('scope boundary: NO per-field icon when no aiTrace, but the field label still renders', () => {
    render(
      <ComparisonWithDrafts
        decisionsByCoord={decisionsByCoord}
        entityTypes={entityTypes}
        instances={instances}
        formValues={{}}
        finalized={false}
        currentUserId="me"
        reviewerLabelById={reviewerLabelById}
        reviewerAvatarById={reviewerAvatarById}
      />,
    );
    expect(screen.queryByRole('button', { name: 'fieldTraceAria' })).not.toBeInTheDocument();
    expect(screen.getByText('Outcome')).toBeInTheDocument();
  });

  it('renders the per-field icon even on a solo/blind run with no peer columns', () => {
    // Empty decisionsByCoord ⇒ zero peer columns; the read-only branch must NOT
    // early-return the "no peers" empty state when aiTrace is present.
    render(
      <ComparisonWithDrafts
        decisionsByCoord={new Map()}
        entityTypes={entityTypes}
        instances={instances}
        formValues={{}}
        finalized={false}
        currentUserId="me"
        reviewerLabelById={{}}
        reviewerAvatarById={{}}
        aiTrace={aiTrace}
      />,
    );
    expect(screen.queryByTestId('run-reviewer-comparison-empty')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'fieldTraceAria' })).toBeInTheDocument();
  });
});
