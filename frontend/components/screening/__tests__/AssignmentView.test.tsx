/**
 * AssignmentView — one record as the caller may see it. The client renders
 * `peer_decisions` and `outcome` exactly as the API returns them.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {fireEvent, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {AssignmentView} from '@/components/screening/AssignmentView';
import type {ScreeningAssignmentRead, ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';
import {server} from '@/test/mocks/server';
import {passKeyGuard} from '@/test/helpers/keyGuard';

const ASSIGNMENT_URL = '*/api/v1/screening/assignments/:assignmentId';
const DECIDE_URL = '*/api/v1/screening/assignments/:assignmentId/decisions';
const ARBITRATION_URL = '*/api/v1/screening/assignments/:assignmentId/arbitration';

const SUGGESTION: NonNullable<ScreeningAssignmentRead['ai_suggestion']> = {
  id: 's1',
  suggestion: 'include',
  confidence: 0.8,
  reason: 'Adults.',
  created_at: '2026-12-01T00:00:00Z',
  engine: {provider: 'openai', model: 'm'},
  prompt_version: 'v1',
  criteria: [],
};

function assignment(overrides: Partial<ScreeningAssignmentRead> = {}): ScreeningAssignmentRead {
  return {
    id: 'a1',
    project_id: 'p1',
    status: 'awaiting_others',
    exclusion_reasons: [],
    article: {
      id: 'art1',
      title: 'Deep learning for sepsis',
      abstract: 'An abstract.',
      authors: ['Smith J'],
      doi: null,
      journal_title: 'Lancet',
      pmid: null,
      publication_year: 2021,
      mesh_terms: null,
      keywords: null,
      article_type: null,
      language: null,
    },
    my_decision: {
      id: 'd1',
      decision: 'include',
      exclusion_reason: null,
      rationale: null,
      created_at: '2026-10-23T00:00:00Z',
    },
    outcome: null,
    peer_decisions: [],
    ai_suggestion: null,
    can_change: false,
    can_resolve: false,
    copies_differ: false,
    ...overrides,
  };
}

function serveAssignment(read: ScreeningAssignmentRead) {
  const calls = {count: 0};
  server.use(
    http.get(ASSIGNMENT_URL, () => {
      calls.count += 1;
      return HttpResponse.json({ok: true, data: read});
    }),
  );
  return calls;
}

function failAssignment(status: number, code: string) {
  server.use(
    http.get(ASSIGNMENT_URL, () => HttpResponse.json({ok: false, error: {code, message: code}}, {status})),
  );
}

const ROW: ScreeningRecordRow = {
  article_id: 'art1',
  assignment_id: 'a1',
  phase: 'title_abstract',
  doi: null,
  first_author: 'Smith J',
  has_pdf: false,
  held_as_duplicate: false,
  selected_elsewhere: false,
  ingestion_source: null,
  journal_title: 'Lancet',
  my_decision: 'include',
  my_exclusion_reason: null,
  outcome: null,
  outcome_exclusion_reason: null,
  outcome_kind: null,
  ta_outcome: null,
  ta_outcome_kind: null,
  ta_reviewer_count: null,
  pmid: null,
  publication_year: 2021,
  queue_rank: 1,
  status: 'waiting',
  title: 'Deep learning for sepsis',
};

function config(canReview: boolean, canArbitrate = false, fullText: number | null = null): ScreeningConfigRead {
  return {
    can_arbitrate: canArbitrate,
    can_manage: false,
    can_review: canReview,
    enrolled: 1,
    exclusion_reasons: [],
    reviewer_capable: 2,
    reviewer_count: 2,
    full_text_reviewer_count: fullText,
    full_text_enrolled: 0,
  };
}

function renderView({
  canReview = true,
  canArbitrate = false,
  row = ROW,
  fullText = null,
}: {canReview?: boolean; canArbitrate?: boolean; row?: ScreeningRecordRow; fullText?: number | null} = {}) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const onNotInPhase = vi.fn();
  const {unmount} = render(
    <QueryClientProvider client={client}>
      <AssignmentView
        assignmentId="a1"
        row={row}
        config={config(canReview, canArbitrate, fullText)}
        phase="title_abstract"
        criteria={{inclusion: [], exclusion: []}}
        maximized={false}
        onDecided={vi.fn()}
        onNotInPhase={onNotInPhase}
      />
    </QueryClientProvider>,
  );
  return {onNotInPhase, client, unmount};
}

describe('AssignmentView', () => {
  it('hands a missing assignment to onNotInPhase, with no back button', async () => {
    failAssignment(404, 'NOT_FOUND');
    const {onNotInPhase} = renderView();
    await waitFor(() => expect(onNotInPhase).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole('button', {name: 'Back to screening'})).toBeNull();
  });

  it('shows no peers while the record is blind', async () => {
    serveAssignment(assignment());
    renderView();
    expect(await screen.findByRole('heading', {name: 'Deep learning for sepsis'})).toBeInTheDocument();
    expect(screen.getByText('Waiting for others')).toBeInTheDocument();
    expect(screen.getByText('Your decision')).toBeInTheDocument();
    expect(screen.queryByText('Other reviewers')).not.toBeInTheDocument();
    expect(screen.queryByText('Outcome')).not.toBeInTheDocument();
  });

  it('says that the record is selected elsewhere', async () => {
    serveAssignment(assignment());
    renderView({row: {...ROW, status: 'to_screen', selected_elsewhere: true}});
    expect(await screen.findByText('Selected elsewhere')).toBeInTheDocument();
  });

  it('shows the outcome and peers once decided', async () => {
    serveAssignment(
      assignment({
        status: 'decided',
        outcome: {decision: 'include', exclusion_reason: null, kind: 'consensus', reasons_differ: false, settled_by_me: false},
        peer_decisions: [
          {
            id: 'd2',
            decision: 'include',
            exclusion_reason: null,
            rationale: null,
            created_at: '2026-10-23T00:00:00Z',
            reviewer_id: 'u2',
            reviewer_name: 'Ana Lima',
          },
        ],
      }),
    );
    renderView({row: {...ROW, status: 'included', outcome: 'include', outcome_kind: 'consensus'}});
    expect(await screen.findByText('Outcome')).toBeInTheDocument();
    expect(screen.getByText('Included')).toBeInTheDocument();
    expect(screen.getByText('consensus')).toBeInTheDocument();
    expect(screen.getByText('Other reviewers')).toBeInTheDocument();
    expect(screen.getByText('Ana Lima')).toBeInTheDocument();
    expect(screen.queryByText('Reviewers gave different reasons')).not.toBeInTheDocument();
  });

  it('shows a decided reviewer their decision read-only', async () => {
    serveAssignment(assignment());
    renderView({canReview: true});
    await screen.findByRole('heading', {name: 'Deep learning for sepsis'});
    expect(screen.getByText('Your decision')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Include'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Exclude'})).not.toBeInTheDocument();
  });

  it('hides decision buttons from a reviewer not seated on the record', async () => {
    serveAssignment(assignment({status: 'conflict', my_decision: null}));
    renderView({canReview: true});
    await screen.findByRole('heading', {name: 'Deep learning for sepsis'});
    expect(screen.queryByRole('button', {name: 'Include'})).not.toBeInTheDocument();
  });

  it('lets a reviewer decide a record they have not decided', async () => {
    const calls = serveAssignment(assignment({status: 'awaiting_me', my_decision: null}));
    let body: unknown = null;
    server.use(
      http.post(DECIDE_URL, async ({request}) => {
        body = await request.json();
        return HttpResponse.json({ok: true, data: assignment()});
      }),
    );
    const user = userEvent.setup();
    renderView({canReview: true, row: {...ROW, status: 'to_screen', my_decision: null}});
    await screen.findByRole('heading', {name: 'Deep learning for sepsis'});
    expect(calls.count).toBe(1);

    await user.click(screen.getByRole('button', {name: 'Exclude'}));

    await waitFor(() => expect(body).toEqual({decision: 'exclude'}));
    await waitFor(() => expect(calls.count).toBe(2));
  });

  it('sends one decision for two back-to-back keys', async () => {
    serveAssignment(assignment({status: 'awaiting_me', my_decision: null}));
    const bodies: unknown[] = [];
    server.use(
      http.post(DECIDE_URL, async ({request}) => {
        bodies.push(await request.json());
        return HttpResponse.json({ok: true, data: assignment()});
      }),
    );
    const {client} = renderView({canReview: true});
    await screen.findByRole('heading', {name: 'Deep learning for sepsis'});
    passKeyGuard();

    fireEvent.keyDown(window, {key: '1'});
    fireEvent.keyDown(window, {key: '2'});

    // A decision starts its mutation synchronously in the key handler.
    expect(client.getMutationCache().getAll()).toHaveLength(1);
    await waitFor(() => expect(bodies).toEqual([{decision: 'include'}]));
  });

  it('decides again once a failed first decision settles', async () => {
    serveAssignment(assignment({status: 'awaiting_me', my_decision: null}));
    const bodies: unknown[] = [];
    server.use(
      http.post(DECIDE_URL, async ({request}) => {
        bodies.push(await request.json());
        if (bodies.length === 1) {
          return HttpResponse.json({ok: false, error: {code: 'INTERNAL_ERROR', message: 'x'}}, {status: 500});
        }
        return HttpResponse.json({ok: true, data: assignment()});
      }),
    );
    const user = userEvent.setup();
    renderView({canReview: true});
    await screen.findByRole('heading', {name: 'Deep learning for sepsis'});

    await user.click(screen.getByRole('button', {name: 'Include'}));
    await waitFor(() => expect(bodies).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('button', {name: 'Exclude'})).toBeEnabled());
    await user.click(screen.getByRole('button', {name: 'Exclude'}));

    await waitFor(() => expect(bodies).toEqual([{decision: 'include'}, {decision: 'exclude'}]));
  });

  it('hides decision buttons from viewers', async () => {
    serveAssignment(assignment({my_decision: null}));
    renderView({canReview: false});
    await screen.findByRole('heading', {name: 'Deep learning for sepsis'});
    expect(screen.queryByRole('button', {name: 'Include'})).not.toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Exclude'})).not.toBeInTheDocument();
  });

  it('shows the AI suggestion beside the record and sends its id with the decision', async () => {
    serveAssignment(assignment({status: 'awaiting_me', my_decision: null, ai_suggestion: SUGGESTION}));
    let body: unknown = null;
    server.use(
      http.post(DECIDE_URL, async ({request}) => {
        body = await request.json();
        return HttpResponse.json({ok: true, data: assignment()});
      }),
    );
    const user = userEvent.setup();
    renderView({canReview: true, row: {...ROW, status: 'to_screen', my_decision: null}});
    expect(await screen.findByRole('region', {name: 'AI suggestion'})).toBeInTheDocument();

    await user.click(screen.getByRole('button', {name: 'Exclude'}));

    await waitFor(() => expect(body).toEqual({decision: 'exclude', ai_suggestion_id: 's1'}));
  });

  it('renders no panel and sends no suggestion id while the server hides it', async () => {
    serveAssignment(assignment({status: 'awaiting_me', my_decision: null, ai_suggestion: null}));
    let body: Record<string, unknown> | null = null;
    server.use(
      http.post(DECIDE_URL, async ({request}) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json({ok: true, data: assignment()});
      }),
    );
    const user = userEvent.setup();
    renderView({canReview: true, row: {...ROW, status: 'to_screen', my_decision: null}});
    await screen.findByRole('heading', {name: 'Deep learning for sepsis'});
    expect(screen.queryByRole('region', {name: 'AI suggestion'})).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Exclude'}));

    await waitFor(() => expect(body).toEqual({decision: 'exclude'}));
    expect(body).not.toHaveProperty('ai_suggestion_id');
  });

  it('never records or pre-fills a decision from the suggestion (the AI never decides)', async () => {
    serveAssignment(
      assignment({
        status: 'awaiting_me',
        my_decision: null,
        ai_suggestion: {...SUGGESTION, suggestion: 'exclude'},
      }),
    );
    const posted: unknown[] = [];
    server.use(
      http.post(DECIDE_URL, async ({request}) => {
        posted.push(await request.json());
        return HttpResponse.json({ok: true, data: assignment()});
      }),
    );
    const user = userEvent.setup();
    renderView({canReview: true, row: {...ROW, status: 'to_screen', my_decision: null}});
    const region = await screen.findByRole('region', {name: 'AI suggestion'});

    await user.click(region);
    await user.click(screen.getByText('Suggests exclude'));
    await user.click(screen.getByText('Adults.'));

    expect(posted).toHaveLength(0);
    expect(screen.queryByRole('textbox')).toBeNull();
    // No decision button is drawn as recorded or chosen: the form is exactly as without a suggestion.
    for (const name of ['Include', 'Exclude', 'Maybe']) {
      expect(screen.getByRole('button', {name})).toBeEnabled();
    }
    expect(screen.queryByText(/recorded/i)).toBeNull();
  });

  it('refetches the record and says so when the suggestion went stale', async () => {
    const calls = serveAssignment(assignment({status: 'awaiting_me', my_decision: null, ai_suggestion: SUGGESTION}));
    let posts = 0;
    server.use(
      http.post(DECIDE_URL, () => {
        posts += 1;
        return HttpResponse.json(
          {ok: false, error: {code: 'SCREENING_AI_SUGGESTION_STALE', message: 'x'}},
          {status: 409},
        );
      }),
    );
    const user = userEvent.setup();
    renderView({canReview: true, row: {...ROW, status: 'to_screen', my_decision: null}});
    await screen.findByRole('region', {name: 'AI suggestion'});

    await user.click(screen.getByRole('button', {name: 'Include'}));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('The AI suggestion changed, so the record was read again. Answer it again.'),
    );
    await waitFor(() => expect(calls.count).toBe(2));
    // No silent retry: exactly one post.
    expect(posts).toBe(1);
  });

  const PEER = {id: 'dB', reviewer_id: 'rB', reviewer_name: 'Ana Lima', decision: 'exclude' as const, exclusion_reason: null, rationale: null, created_at: '2026-10-01T11:00:00Z'};

  it('lets one of the pair record what was agreed, their own answer listed as You', async () => {
    serveAssignment(assignment({status: 'conflict', can_resolve: true, peer_decisions: [PEER]}));
    let body: unknown = null;
    server.use(
      http.post(ARBITRATION_URL, async ({request}) => {
        body = await request.json();
        return HttpResponse.json({ok: true, data: assignment({status: 'decided'})});
      }),
    );
    const user = userEvent.setup();
    renderView({row: {...ROW, status: 'conflict'}});

    expect(await screen.findByText('You')).toBeInTheDocument();
    expect(screen.getByText('Reviewer A')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Use your answer'}));

    await waitFor(() => expect(body).toEqual({ruled_on_decision_ids: ['d1', 'dB'], selected_decision_id: 'd1'}));
  });

  it('says why a record is asked again after a merge, to one person and to a pair', async () => {
    const SENTENCE = 'A removed copy of this record was answered differently.';
    for (const peers of [[], [{...PEER, decision: 'include' as const}]]) {
      serveAssignment(assignment({status: 'conflict', can_resolve: true, copies_differ: true, peer_decisions: peers}));
      const {unmount} = renderView({row: {...ROW, status: 'conflict'}});
      const sentence = await screen.findByText(SENTENCE);
      const use = screen.getByRole('button', {name: 'Use your answer'});
      expect(sentence.compareDocumentPosition(use)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      unmount();
    }
    serveAssignment(assignment({status: 'conflict', can_resolve: true, peer_decisions: [PEER]}));
    renderView({row: {...ROW, status: 'conflict'}});
    await screen.findByRole('button', {name: 'Use your answer'});
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });

  it('offers no ruling to somebody the server does not let resolve', async () => {
    serveAssignment(assignment({status: 'conflict', my_decision: null, peer_decisions: [PEER]}));
    renderView({canArbitrate: true, row: {...ROW, status: 'conflict', my_decision: null}});
    await screen.findByRole('heading', {name: 'Deep learning for sepsis'});
    expect(screen.queryByRole('button', {name: 'Decide differently'})).toBeNull();
  });

  it('offers the answer again, not a ruling, when both are open (one person said Maybe)', async () => {
    serveAssignment(assignment({status: 'conflict', can_change: true, can_resolve: true}));
    renderView({row: {...ROW, status: 'conflict'}});
    expect(await screen.findByRole('button', {name: 'Exclude'})).toBeEnabled();
    expect(screen.queryByRole('button', {name: 'Decide differently'})).toBeNull();
  });

  it.each([
    [null, false],
    [2, true],
  ])('lets a Maybe be adopted only with a full-text step (full text: %s)', async (fullText, adoptable) => {
    serveAssignment(assignment({status: 'conflict', can_resolve: true, peer_decisions: [{...PEER, decision: 'maybe'}]}));
    renderView({row: {...ROW, status: 'conflict'}, fullText});
    expect(await screen.findByText('Reviewer A')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: "Use Reviewer A's decision"}) !== null).toBe(adoptable);
  });

  it('keeps the outcome beside the form while an agreed answer can still change', async () => {
    serveAssignment(
      assignment({
        status: 'decided',
        can_resolve: true,
        outcome: {decision: 'include', exclusion_reason: null, kind: 'arbitrated', reasons_differ: false, settled_by_me: false},
        peer_decisions: [PEER],
      }),
    );
    renderView({row: {...ROW, status: 'included'}});
    expect(await screen.findByRole('heading', {name: 'Outcome'})).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: 'Change what was agreed'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Use your answer'})).toBeInTheDocument();
  });

  it('sends the suggestion id with a ruling', async () => {
    const peers = [
      {id: 'dA', reviewer_id: 'rA', reviewer_name: null, decision: 'include' as const, exclusion_reason: null, rationale: null, created_at: '2026-10-01T10:00:00Z'},
      {id: 'dB', reviewer_id: 'rB', reviewer_name: null, decision: 'exclude' as const, exclusion_reason: null, rationale: null, created_at: '2026-10-01T11:00:00Z'},
    ];
    serveAssignment(
      assignment({status: 'conflict', my_decision: null, peer_decisions: peers, ai_suggestion: SUGGESTION, can_resolve: true}),
    );
    let body: unknown = null;
    server.use(
      http.post(ARBITRATION_URL, async ({request}) => {
        body = await request.json();
        return HttpResponse.json({ok: true, data: assignment()});
      }),
    );
    const user = userEvent.setup();
    renderView({canReview: false, canArbitrate: true, row: {...ROW, status: 'conflict', my_decision: null}});
    expect(await screen.findByRole('region', {name: 'AI suggestion'})).toBeInTheDocument();

    await user.click(screen.getByRole('button', {name: "Use Reviewer B's decision"}));

    await waitFor(() =>
      expect(body).toEqual({ruled_on_decision_ids: ['dA', 'dB'], selected_decision_id: 'dB', ai_suggestion_id: 's1'}),
    );
  });
});
