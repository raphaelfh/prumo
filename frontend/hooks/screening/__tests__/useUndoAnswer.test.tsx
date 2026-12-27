/**
 * Undo last answer, on the full-text workspace it lives in: offered only while the records read says there is
 * an answer to take back, it opens that record again, and it is never sent beside another answer.
 */
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn()})}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: 'u1'}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <div data-testid="pdf" />}));

import {
  ALPHA,
  assignmentFor,
  BETA,
  DECIDE_URL,
  fail,
  ok,
  panel,
  records,
  RECORDS_URL,
  renderWorkspace,
  search,
  serveAssignments,
} from '@/components/screening/__tests__/screeningWorkspace.fixtures';
import {passKeyGuard} from '@/test/helpers/keyGuard';
import {server} from '@/test/mocks/server';

const UNDO_URL = '*/api/v1/projects/:projectId/screening/undo';
const UNDO = 'Undo last answer';
const UNDOABLE = {decision_id: 'd1', assignment_id: 'a1'};
const ANSWERED = {...ALPHA, status: 'waiting' as const, my_decision: 'include' as const};
const REOPENED = {...assignmentFor(ALPHA), status: 'awaiting_me' as const};

/** A records read whose `undoable` can change between reads. */
function serve(undoable: typeof UNDOABLE | null) {
  const current = {rows: [ANSWERED, BETA], undoable};
  server.use(http.get(RECORDS_URL, () => ok({...records(current.rows, 'full_text'), undoable: current.undoable})));
  serveAssignments([ANSWERED, BETA]);
  return current;
}

describe('Undo last answer', () => {
  it('is not offered while there is nothing to take back', async () => {
    serve(null);
    renderWorkspace();
    await screen.findByRole('button', {name: 'Beta cohort'});
    expect(screen.queryByRole('button', {name: UNDO})).toBeNull();
  });

  it('takes the answer back and opens the record again', async () => {
    const current = serve(UNDOABLE);
    let body: unknown = null;
    server.use(
      http.post(UNDO_URL, async ({request}) => {
        body = await request.json();
        current.rows = [ALPHA, BETA];
        current.undoable = null;
        return ok({assignment: REOPENED, undoable: null});
      }),
    );
    const user = userEvent.setup();
    renderWorkspace();

    await user.click(await screen.findByRole('button', {name: UNDO}));

    await waitFor(() => expect(body).toEqual({phase: 'full_text', decision_id: 'd1'}));
    await waitFor(() => expect(search().get('article')).toBe('art1'));
    expect(await within(panel() as HTMLElement).findByRole('button', {name: /^Include/})).toBeEnabled();
    expect(screen.queryByRole('button', {name: UNDO})).toBeNull();
  });

  it('says why a refused undo did nothing', async () => {
    serve(UNDOABLE);
    server.use(http.post(UNDO_URL, () => fail(409, 'SCREENING_UNDO_CLOSED')));
    const user = userEvent.setup();
    renderWorkspace();

    await user.click(await screen.findByRole('button', {name: UNDO}));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('This answer can no longer be undone.'));
    expect(search().get('article')).toBeNull();
  });

  it('holds the next answer while the undo is running', async () => {
    serve(UNDOABLE);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const posted: unknown[] = [];
    server.use(
      http.post(UNDO_URL, async () => {
        await held;
        return HttpResponse.json({ok: true, data: {assignment: REOPENED, undoable: null}});
      }),
      http.post(DECIDE_URL, async ({request}) => {
        posted.push(await request.json());
        return ok(assignmentFor(BETA));
      }),
    );
    const user = userEvent.setup();
    renderWorkspace({path: '/projects/p1?tab=screening&screeningTab=full_text&article=art2'});
    await within(await waitFor(() => panel() as HTMLElement)).findByRole('button', {name: /^Include/});

    await user.click(screen.getByRole('button', {name: UNDO}));
    await user.keyboard('1');

    expect(within(panel() as HTMLElement).getByRole('button', {name: /^Include/})).toBeDisabled();
    expect(posted).toEqual([]);
    release();
    await waitFor(() => expect(search().get('article')).toBe('art1'));
  });

  it('holds the undo while an answer is running', async () => {
    serve(UNDOABLE);
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.post(DECIDE_URL, async () => {
        await held;
        return ok(assignmentFor(BETA));
      }),
    );
    const user = userEvent.setup();
    renderWorkspace({path: '/projects/p1?tab=screening&screeningTab=full_text&article=art2'});
    await within(await waitFor(() => panel() as HTMLElement)).findByRole('button', {name: /^Include/});

    passKeyGuard();
    await user.keyboard('1');

    await waitFor(() => expect(screen.getByRole('button', {name: UNDO})).toBeDisabled());
    release();
    await waitFor(() => expect(screen.getByRole('button', {name: UNDO})).toBeEnabled());
  });
});
