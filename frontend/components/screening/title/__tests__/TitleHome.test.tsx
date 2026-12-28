/**
 * The title/abstract home and Setup: the number left, the one button, the last record, the rows
 * and what stands there when nothing is left. Real English copy, the real queue, the API mocked.
 */
import {act, screen, waitFor, within} from '@testing-library/react';
import {http} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => {
  const toast = Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()});
  return {toast};
});
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

const members = vi.hoisted(() => ({data: [] as unknown[]}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({useProjectMembers: () => members}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock(['art1'], 'configured'),
);
vi.mock('@/lib/pdfIdentifiers', () => ({readPdfIdentifiers: async () => ({})}));
vi.mock('@/components/reporting/MethodsView', () => ({MethodsView: () => <p>Draft methods</p>}));

const phone = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPhone: () => phone.value,
}));

import {SetupView} from '@/components/screening/title/SetupView';
import {answerQueueOf, clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';
import {
  address,
  answered,
  ASSIGNMENT_URL,
  client,
  config,
  DECISIONS_URL,
  fail,
  heading,
  held,
  MANAGER,
  ok,
  onMethods,
  onSetup,
  POLICY_URL,
  read,
  RECORDS_URL,
  renderHome,
  request,
  restartRows,
  row,
  serve,
  UNDO_URL,
  VIEWER,
} from '@/test/helpers/titleHome';
import {server} from '@/test/mocks/server';

beforeEach(() => {
  restartRows();
  members.data = [];
  phone.value = false;
  localStorage.clear();
  onSetup.mockClear();
  onMethods.mockClear();
});
afterEach(() => {
  clearAnswerQueues();
  client?.clear();
  vi.useRealTimers();
});

describe('TitleHome', () => {
  it('gives an empty project Import records', async () => {
    serve([], config({enrolled: 0}));
    renderHome();
    expect(await screen.findByRole('link', {name: 'Import records'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /Start screening|Continue/})).toBeNull();
  });

  it('gives a viewer of an empty project no link', async () => {
    serve([], config({...VIEWER, enrolled: 0}));
    renderHome();
    await screen.findByText('No records yet');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('has a working button with nothing chosen, and no set-up before it', async () => {
    serve([row()], config({reviewer_count: null, title_abstract_decides: null, full_text_decides: null}), {
      reviewer_count: null,
    });
    const {user} = renderHome();
    await user.click(await screen.findByRole('button', {name: 'Start screening'}));
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract&read=1');
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('says Continue after an answer, and Enter presses it', async () => {
    serve([answered(1), row()]);
    const {user} = renderHome();
    await screen.findByRole('button', {name: 'Continue'});
    await user.keyboard('{Enter}');
    expect(address()).toContain('read=1');
  });

  it('counts my answers while nothing is decided', async () => {
    serve([row({status: 'waiting', my_decision: 'include'}), row()]);
    renderHome();
    expect(await heading('1 left')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /All records.*1 of 2 answered\./})).toBeInTheDocument();
  });

  it("does not move my number for a colleague's waiting answer", async () => {
    serve([row({status: 'in_review'}), row()]);
    renderHome();
    expect(await screen.findByRole('button', {name: /All records.*0 of 2 answered\./})).toBeInTheDocument();
  });

  it('opens Setup, All records and Methods from the rows', async () => {
    serve([row()]);
    const {user} = renderHome();
    await user.click(await screen.findByRole('button', {name: /Who decides.*One person decides\./}));
    expect(onSetup).toHaveBeenCalled();
    await user.click(screen.getByRole('button', {name: /Methods.*Counts and wording to copy\./}));
    expect(onMethods).toHaveBeenCalled();
    await user.click(screen.getByRole('button', {name: /All records/}));
    expect(address()).toBe('?tab=screening&screeningTab=all_records');
  });

  it('shows ten last answers, newest first, without any AI result', async () => {
    serve(Array.from({length: 12}, (_, i) => answered(i + 1)));
    const {user} = renderHome();
    const list = await screen.findByRole('list', {name: 'Your last answers'});
    const items = within(list).getAllByRole('button');
    expect(items).toHaveLength(10);
    expect(items[0]).toHaveTextContent('Record 12');
    expect(items[9]).toHaveTextContent('Record 3');
    expect(list).not.toHaveTextContent(/AI/);
    await user.click(items[1]);
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract&article=art11');
  });

  it('shows the criteria on a first visit', async () => {
    serve([row()]);
    renderHome();
    expect(await screen.findByText('Adults')).toBeInTheDocument();
    expect(screen.getByText('Animal study')).toBeInTheDocument();
    expect(screen.queryByRole('list', {name: 'Your last answers'})).toBeNull();
  });

  it('has no last answers on a phone, and the criteria on a first visit', async () => {
    phone.value = true;
    serve([answered(1), row()]);
    const first = renderHome();
    await screen.findByRole('button', {name: 'Continue'});
    expect(screen.queryByRole('list', {name: 'Your last answers'})).toBeNull();
    first.unmount();
    serve([row()]);
    renderHome();
    expect(await screen.findByText('Adults')).toBeInTheDocument();
  });

  it('has two columns from 40rem and one under it', async () => {
    serve([row()]);
    const {container} = renderHome();
    await heading('1 left');
    const grid = container.querySelector('[data-testid="home-grid"]') as HTMLElement;
    expect(grid.className).toContain('@[40rem]:grid-cols-');
    expect(grid.parentElement?.className).toContain('@container');
    // Full width on a phone only, not in a content column beside the open panel.
    expect(screen.getByRole('button', {name: /^Start/})).toHaveClass('w-full', '@[28rem]:w-auto');
  });

  it.each([
    [MANAGER, true],
    [{can_manage: false, can_review: true, can_arbitrate: false}, false],
  ])('says there are no criteria, with the link for a manager only', async (roles, linked) => {
    serve([row()], config({...roles, exclusion_reasons: []}), {inclusion_criteria: [], exclusion_reasons: []});
    renderHome();
    await heading('1 left');
    const link = screen.queryByRole('link', {name: 'Add include and exclude criteria'});
    if (linked) {
      expect(link).toHaveAttribute('href', '/projects/p1?tab=protocol&section=eligibility');
      expect(link).toHaveClass('relative', 'inline-block', '[@media(pointer:coarse)]:after:h-11');
    } else expect(screen.queryByText('The protocol has no criteria yet.')).toBeNull();
    expect(Boolean(link)).toBe(linked);
  });

  it('gives a viewer the counts and the rows, no button and no record', async () => {
    serve([answered(1, {my_decision: null}), row()], config(VIEWER));
    renderHome();
    expect(await heading('2 records. 1 decided.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: /Who decides/})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /Start screening|Continue|Look again|Undo/})).toBeNull();
    expect(screen.queryByText('Adults')).toBeNull();
  });

  it('shows Look again and Undo after a reload, also with nothing left', async () => {
    const last = answered(1);
    serve([last], config(), {undoable: {assignment_id: last.assignment_id, decision_id: 'd1'}});
    renderHome();
    await heading('1 screened.');
    expect(screen.getByText('Barros 2022.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Look again'})).toBeInTheDocument();
    // The home has the room: the line folds before the name is cut.
    expect(screen.getByRole('button', {name: 'Undo'}).parentElement?.parentElement).toHaveClass('flex-wrap');
  });

  it('opens the queue on the record Undo took back', async () => {
    const last = answered(1);
    serve([last, row()], config(), {undoable: {assignment_id: last.assignment_id, decision_id: 'd1'}});
    server.use(
      http.post(UNDO_URL, () =>
        ok({
          assignment: {
            id: last.assignment_id,
            project_id: 'p1',
            status: 'awaiting_me',
            my_decision: null,
            outcome: null,
            can_change: false,
            can_resolve: false,
            article: {id: last.article_id, title: last.title, authors: null, publication_year: null},
          },
          undoable: null,
        }),
      ),
    );
    const {user} = renderHome({at: '&article=a9&phase=full_text&list=1&pdf=missing&status=all'});
    await user.click(await screen.findByRole('button', {name: 'Undo'}));
    // Nothing of the place before stays.
    await waitFor(() => expect(address()).toBe('?tab=screening&screeningTab=title_abstract&read=1'));
  });

  it('a press on Undo counts when the save of that answer ends under it', async () => {
    const open = row();
    serve([open, row()]);
    let release = () => {};
    const saved = new Promise<void>((resolve) => {
      release = resolve;
    });
    const undone = vi.fn();
    const mine = {id: 'd1', decision: 'include', exclusion_reason: null, rationale: null, created_at: '2026-12-01T10:00:00Z'};
    server.use(
      http.post(DECISIONS_URL, async () => {
        await saved;
        return ok({id: open.assignment_id, project_id: 'p1', status: 'awaiting_others', my_decision: mine});
      }),
      http.post(UNDO_URL, async ({request: sent}) => {
        undone(await sent.json());
        return fail(409, 'CONFLICT');
      }),
    );
    const {user} = renderHome();
    await heading('2 left');
    const queue = answerQueueOf('u1', 'p1', 'title_abstract', () => {
      throw new Error('the home made it');
    });
    act(() => void queue.answer(open.assignment_id, {decision: 'include'}));
    const undo = await screen.findByRole('button', {name: 'Undo'});
    await user.pointer({keys: '[MouseLeft>]', target: undo});
    release();
    await waitFor(() => expect(queue.snapshot().unsaved).toBe(false));
    await heading('1 left');
    await user.pointer({keys: '[/MouseLeft]', target: undo});
    await waitFor(() => expect(undone).toHaveBeenCalledWith({phase: 'title_abstract', decision_id: 'd1'}));
  });

  it('shows an unsaved answer with Retry', async () => {
    const open = row();
    serve([open, row()]);
    let tries = 0;
    server.use(
      http.post(DECISIONS_URL, () => {
        tries += 1;
        return fail(500, 'INTERNAL_ERROR');
      }),
      http.get(ASSIGNMENT_URL, () => ok({id: open.assignment_id, project_id: 'p1', status: 'awaiting_me', my_decision: null})),
    );
    const {user} = renderHome();
    await screen.findByRole('button', {name: 'Start screening'});
    act(() => {
      answerQueueOf('u1', 'p1', 'title_abstract', () => {
        throw new Error('the home made it');
      }).answer(open.assignment_id, {decision: 'include'});
    });
    expect(await screen.findByText('Not saved: Barros 2022')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Retry'}));
    await waitFor(() => expect(tries).toBe(2));
  });

  describe('with nothing left', () => {
    it('leaves zero parts out and has one button, for the first that is not zero', async () => {
      serve([answered(1), answered(2, {status: 'conflict'})], config(MANAGER));
      const {user} = renderHome();
      expect(await heading('2 screened.')).toBeInTheDocument();
      expect(await screen.findByText('1 to resolve.')).toBeInTheDocument();
      expect(screen.queryByText(/for full text|possible duplicate/)).toBeNull();
      expect(await screen.findByRole('link', {name: 'Open included reports'})).toBeInTheDocument();
      await user.click(screen.getByRole('button', {name: 'Go to Second look'}));
      expect(address()).toBe('?tab=screening&screeningTab=second_look');
    });

    it('names the possible duplicates that wait, with the button for a manager, and never says done', async () => {
      serve(
        [answered(1, {status: 'waiting'}), row({held_as_duplicate: true}), row({held_as_duplicate: true})],
        config(MANAGER),
      );
      const {user} = renderHome();
      expect(await screen.findByText('2 wait as possible duplicates.')).toBeInTheDocument();
      expect(screen.queryByText(/done/i)).toBeNull();
      await user.click(screen.getByRole('button', {name: 'Compare duplicates'}));
      expect(address()).toBe('?tab=screening&screeningTab=duplicates');
    });

    it('tells a reviewer that a manager compares them', async () => {
      serve([answered(1), row({held_as_duplicate: true})]);
      renderHome();
      expect(await screen.findByText('1 waits as a possible duplicate.')).toBeInTheDocument();
      expect(screen.getByText('A manager compares them.')).toBeInTheDocument();
      expect(screen.queryByRole('button', {name: 'Compare duplicates'})).toBeNull();
    });

    const waitingRows = () => [
      row({status: 'waiting', my_decision: 'include'}),
      row({status: 'waiting', my_decision: 'include'}),
      row({status: 'waiting', my_decision: 'include', selected_elsewhere: true}),
    ];
    const member = (user_id: string, role: string, name: string) => ({user_id, role, user_full_name: name});

    it('names the colleague with exactly two who can screen', async () => {
      members.data = [member('u1', 'manager', 'Me'), member('u2', 'reviewer', 'Ana'), member('u3', 'viewer', 'Vi')];
      serve(waitingRows(), config({reviewer_count: 2}));
      renderHome();
      expect(await heading('You are done. Ana has 2 left.')).toBeInTheDocument();
    });

    it.each([
      ['to resolve', {ta: true}],
      ['for full text', {ft: true}],
      ['for full text, once that read fails', {broken: true}],
    ])('does not say done while something is %s', async (_, {ta = false, ft = false, broken = false}: {ta?: boolean; ft?: boolean; broken?: boolean}) => {
      serve(
        [row({status: 'waiting', my_decision: 'include'}), ...(ta ? [row({status: 'conflict', my_decision: 'include'})] : [])],
        config({reviewer_count: 2, full_text_reviewer_count: ft || broken ? 1 : null}),
      );
      server.use(
        http.get(RECORDS_URL, ({request: asked}) => {
          if (new URL(asked.url).searchParams.get('phase') !== 'full_text') return ok(held.title);
          return broken ? fail(500, 'INTERNAL_ERROR') : ok(read([row({phase: 'full_text'})], {phase: 'full_text'}));
        }),
      );
      renderHome();
      expect(await heading('1 waits for a second person.')).toBeInTheDocument();
      expect(screen.queryByText(/done/i)).toBeNull();
    });

    it('does not say done while a changed answer is not saved', async () => {
      const last = answered(1, {status: 'waiting'});
      serve([last], config({reviewer_count: 2}));
      server.use(
        http.post(DECISIONS_URL, () => fail(500, 'INTERNAL_ERROR')),
        http.get(ASSIGNMENT_URL, () => fail(500, 'INTERNAL_ERROR')),
      );
      renderHome();
      await heading('You are done. 1 waits for a second person.');
      act(() => {
        void answerQueueOf('u1', 'p1', 'title_abstract', () => {
          throw new Error('the home made it');
        }).change(
          {id: last.assignment_id, articleId: last.article_id, name: 'Barros 2022', rank: 1, order: null},
          {decision: 'exclude'},
        );
      });
      expect(await screen.findByText('Not saved: Barros 2022')).toBeInTheDocument();
      expect(screen.queryByText(/done/i)).toBeNull();
    });

    it('names nobody with three who can screen', async () => {
      members.data = [member('u1', 'manager', 'Me'), member('u2', 'reviewer', 'Ana'), member('u3', 'consensus', 'Bo')];
      serve(waitingRows(), config({reviewer_count: 2}));
      renderHome();
      expect(await heading('You are done. 2 wait for a second person.')).toBeInTheDocument();
    });

    it('reads again every minute while waiting, until there is something to resolve', async () => {
      vi.useFakeTimers({shouldAdvanceTime: true});
      serve([row({status: 'waiting', my_decision: 'include'})], config({reviewer_count: 2}));
      renderHome();
      expect(await heading('You are done. 1 waits for a second person.')).toBeInTheDocument();
      held.title = read([row({status: 'conflict', my_decision: 'include'})]);
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      expect(await screen.findByText('1 to resolve.')).toBeInTheDocument();
      expect(screen.queryByText(/second person/)).toBeNull();
      const reads = held.reads;
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      expect(held.reads).toBe(reads);
    });
  });

  it('says new records after finishing, and left when a released copy is among them', async () => {
    const copy = row({held_as_duplicate: true});
    serve([answered(1), copy]);
    const done = renderHome();
    await heading('1 screened.');
    done.unmount();
    clearAnswerQueues();

    serve([answered(1), copy, row(), row()]);
    const fresh = renderHome();
    expect(await heading('2 new records to screen')).toBeInTheDocument();
    fresh.unmount();
    clearAnswerQueues();

    serve([answered(1), row(), {...copy, held_as_duplicate: false}]);
    renderHome();
    expect(await heading('2 left')).toBeInTheDocument();
  });

  it('a last answer with no known author says its year, not its title twice', async () => {
    serve([answered(1, {title: 'Alone', first_author: null, publication_year: 2020}), row()]);
    renderHome();
    expect(await screen.findByRole('button', {name: /^Alone\s*2020/})).toBeVisible();
  });

  it('does not call an answer that was taken back a new record', async () => {
    const last = answered(1);
    serve([last]);
    const done = renderHome();
    await heading('1 screened.');
    done.unmount();
    clearAnswerQueues();

    serve([{...last, status: 'to_screen', my_decision: null, my_answered_at: null}]);
    renderHome();
    expect(await heading('1 left')).toBeInTheDocument();
  });

  it('shows the duplicate check to a manager only', async () => {
    const running = {records: 12, status: 'running'} as DuplicateCheckRead;
    serve([row()], config(MANAGER));
    const first = renderHome({check: running});
    expect(await screen.findByText(/12/)).toBeInTheDocument();
    first.unmount();
    const failed = renderHome({check: {records: 12, status: 'failed'} as DuplicateCheckRead});
    expect(await screen.findByRole('button', {name: 'Retry'})).toBeInTheDocument();
    failed.unmount();
    const stopped = renderHome({stopped: true});
    await stopped.user.click(await screen.findByRole('button', {name: 'Retry'}));
    expect(request.retry).toHaveBeenCalled();
    stopped.unmount();
    serve([row()], config());
    renderHome({check: running, stopped: true});
    await heading('1 left');
    expect(screen.queryByRole('button', {name: 'Retry'})).toBeNull();
  });

  it('shows skeletons while loading', () => {
    serve([row()]);
    server.use(http.get(RECORDS_URL, () => new Promise<never>(() => {})));
    renderHome();
    expect(screen.getByRole('region', {busy: true})).toBeInTheDocument();
  });

  it('shows one line and Retry when the read fails', async () => {
    serve([row()]);
    let broken = true;
    server.use(
      http.get(RECORDS_URL, () => (broken ? fail(409, 'SCREENING_NOT_CONFIGURED') : ok(held.title))),
    );
    const {user} = renderHome();
    expect(await screen.findByText('Could not load the records')).toBeInTheDocument();
    broken = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await heading('1 left')).toBeInTheDocument();
  });

  it('keeps the home when a panel view fails', async () => {
    serve([row()], config(MANAGER));
    server.use(http.get(POLICY_URL, () => fail(500, 'INTERNAL_ERROR')));
    renderHome({beside: <SetupView projectId="p1" config={config(MANAGER)} />});
    expect(await screen.findByText('Could not load who decides')).toBeInTheDocument();
    expect(await heading('1 left')).toBeInTheDocument();
  });
});
