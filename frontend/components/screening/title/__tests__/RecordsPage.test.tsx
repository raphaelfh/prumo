/**
 * The page of title and abstract: how many are left, the one button, which records show and their search, the quiet
 * lines, and what stands there when nothing is left. Real English copy, the real queue, the API mocked.
 */
import {act, cleanup, screen, waitFor} from '@testing-library/react';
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
  onSetup,
  POLICY_URL,
  read,
  RECORDS_URL,
  renderPage,
  request,
  restartRows,
  row,
  serve,
  UNDO_URL,
  VIEWER,
} from '@/test/helpers/recordsPage';
import {server} from '@/test/mocks/server';

beforeEach(() => {
  restartRows();
  members.data = [];
  localStorage.clear();
  onSetup.mockClear();
});
afterEach(() => {
  clearAnswerQueues();
  client?.clear();
  vi.useRealTimers();
});

const pill = (name: string) => screen.getByRole('button', {name: new RegExp(`^${name} [\\d,]+$`)});
const titles = () => [...document.querySelectorAll('[data-row-open]')].map((one) => one.textContent);
const field = () => screen.getByPlaceholderText('Search articles…');

describe('RecordsPage', () => {
  it('gives an empty project Import articles', async () => {
    serve([], config({enrolled: 0}));
    renderPage();
    expect(await screen.findByRole('link', {name: 'Import articles'})).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /Start|Continue/})).toBeNull();
  });

  it('gives a viewer of an empty project no link', async () => {
    serve([], config({...VIEWER, enrolled: 0}));
    renderPage();
    await screen.findByText('No articles yet');
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('has a working button with nothing chosen, and no set-up before it', async () => {
    serve([row()], config({reviewer_count: null, title_abstract_decides: null, full_text_decides: null}), {
      reviewer_count: null,
    });
    const {user} = renderPage();
    await user.click(await screen.findByRole('button', {name: 'Start'}));
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract&read=1');
    expect(screen.queryByRole('radio')).toBeNull();
  });

  it('says Continue after an answer, and Enter presses it', async () => {
    serve([answered(1), row()]);
    const {user} = renderPage();
    await screen.findByRole('button', {name: 'Continue'});
    await user.keyboard('{Enter}');
    expect(address()).toContain('read=1');
  });

  it('Enter on a row opens the row, and never starts the queue', async () => {
    serve([row(), row()]);
    const {user} = renderPage();
    (await screen.findByRole('button', {name: 'Record 2'})).focus();
    await user.keyboard('{Enter}');
    expect(address()).toContain('article=art2');
    expect(address()).not.toContain('read=1');
  });

  it('counts my answers while nothing is decided', async () => {
    serve([row({status: 'waiting', my_decision: 'include'}), row()]);
    renderPage();
    expect(await heading('1 left')).toBeInTheDocument();
    expect(pill('Answered')).toHaveTextContent('Answered 1');
    expect(pill('All')).toHaveTextContent('All 2');
  });

  it("does not move my number for a colleague's waiting answer", async () => {
    serve([row({status: 'in_review'}), row()]);
    renderPage();
    await screen.findByRole('table');
    expect(pill('Answered')).toHaveTextContent('Answered 0');
    expect(pill('Answered')).toBeDisabled();
    // The row is there among all, and says nothing of an answer.
    expect(pill('All')).toHaveTextContent('All 2');
  });

  it('shows what is left; Answered has the newest first, and All every record', async () => {
    serve([answered(1), answered(3), answered(2), row(), row()]);
    const {user} = renderPage();
    await screen.findByRole('table');
    expect(pill('To screen')).toHaveAttribute('aria-pressed', 'true');
    expect(titles()).toEqual(['Record 4', 'Record 5']);
    expect(screen.queryByRole('columnheader', {name: 'Your answer'})).toBeNull();
    await user.click(pill('Answered'));
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract&show=answered');
    expect(titles()).toEqual(['Record 2', 'Record 3', 'Record 1']);
    expect(screen.getByRole('columnheader', {name: 'Your answer'})).toBeInTheDocument();
    await user.click(pill('All'));
    expect(titles()).toHaveLength(5);
    expect(screen.getByRole('columnheader', {name: 'Source'})).toBeInTheDocument();
  });

  it('a filter that holds nothing is none: with nothing left the list shows all', async () => {
    serve([answered(1), answered(2)]);
    renderPage({at: '&show=to_screen'});
    await heading('You are done');
    expect(pill('To screen')).toBeDisabled();
    expect(pill('All')).toHaveAttribute('aria-pressed', 'true');
    expect(titles()).toHaveLength(2);
  });

  it('checks go when another filter is chosen', async () => {
    serve([answered(1), row()]);
    const {user} = renderPage();
    await user.click(await screen.findByRole('checkbox', {name: 'Select Record 2'}));
    expect(screen.getByText('1 selected')).toBeInTheDocument();
    await user.click(pill('All'));
    expect(screen.queryByText('1 selected')).toBeNull();
  });

  it('Answered says where a second answer is pending, and what became of the others', async () => {
    serve([answered(1, {status: 'waiting', outcome: null}), answered(2, {outcome: 'exclude', status: 'excluded'})]);
    renderPage({at: '&show=answered'});
    const line = async (name: string) =>
      (await screen.findByRole('button', {name})).closest<HTMLElement>('[data-record-row]')!;
    expect(await line('Record 1')).toHaveTextContent('IncludeSecond answer pending');
    expect(await line('Record 2')).toHaveTextContent('IncludeOutcome: Exclude');
  });

  it('opening the list reads it anew, over what the browser kept', async () => {
    serve([row()]);
    const {client: cache} = renderPage();
    await heading('1 left');
    await waitFor(() => expect(cache.isFetching()).toBe(0));
    const reads = held.reads;
    cleanup();
    held.title = read([row(), row()]);
    renderPage({cache});
    await heading('2 left');
    expect(held.reads).toBe(reads + 1);
  });

  it('/ goes to the search; the counts follow it, and Esc clears it and then leaves it', async () => {
    serve([row({title: 'Alpha'}), row({title: 'Beta'}), answered(1, {title: 'Beta two'})]);
    const {user} = renderPage();
    await screen.findByRole('table');
    await user.keyboard('/');
    expect(field()).toHaveFocus();
    expect(field()).toHaveValue('');
    await user.keyboard('beta');
    expect(titles()).toEqual(['Beta']);
    expect(pill('To screen')).toHaveTextContent('To screen 1');
    expect(pill('All')).toHaveTextContent('All 2');
    // What is left to screen does not follow the search.
    expect(await heading('2 left')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(field()).toHaveValue('');
    expect(field()).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(field()).not.toHaveFocus();
  });

  it('the arrow down goes from the search to the first row', async () => {
    serve([row(), row()]);
    const {user} = renderPage();
    await screen.findByRole('table');
    await user.keyboard('/');
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('button', {name: 'Record 1'})).toHaveFocus();
  });

  it('a search that finds only records elsewhere says so, and leads to them', async () => {
    serve([row({title: 'Alpha'}), answered(1, {title: 'Beta'})]);
    const {user} = renderPage();
    await screen.findByRole('table');
    await user.type(field(), 'beta');
    expect(screen.getByText('No match here.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Show 1 in All'}));
    expect(titles()).toEqual(['Beta']);
    expect(field()).toHaveValue('beta');
  });

  it.each([
    [MANAGER, true],
    [{can_manage: false, can_review: true, can_arbitrate: false}, false],
  ])('says there are no criteria, with the link for a manager only', async (roles, linked) => {
    serve([row()], config({...roles, exclusion_reasons: []}), {inclusion_criteria: [], exclusion_reasons: []});
    renderPage();
    await heading('1 left');
    const link = screen.queryByRole('link', {name: 'Add include and exclude criteria'});
    if (linked) {
      expect(link).toHaveAttribute('href', '/projects/p1?tab=protocol&section=eligibility');
      expect(link).toHaveClass('relative', 'inline-block', '[@media(pointer:coarse)]:after:h-11');
    } else expect(screen.queryByText('The protocol has no criteria yet.')).toBeNull();
    expect(Boolean(link)).toBe(linked);
  });

  it('gives a viewer the counts and the outcomes, no button, no filter and no last record', async () => {
    serve([answered(1, {my_decision: null}), row()], config(VIEWER));
    renderPage();
    expect(await heading('2 articles. 1 decided.')).toBeInTheDocument();
    expect(screen.getByRole('columnheader', {name: 'Outcome'})).toBeInTheDocument();
    expect(screen.queryByRole('group', {name: 'Articles shown'})).toBeNull();
    expect(screen.queryByRole('button', {name: /Start|Continue|Look again|Undo/})).toBeNull();
  });

  it('shows Look again and Undo after a reload, also with nothing left', async () => {
    const last = answered(1);
    serve([last], config(), {undoable: {assignment_id: last.assignment_id, decision_id: 'd1', leaves_included: false}});
    renderPage();
    await heading('You are done');
    expect(screen.getByText('Barros 2022.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Look again'})).toBeInTheDocument();
    // The page has the room: the line folds before the name is cut.
    expect(screen.getByRole('button', {name: 'Undo'}).parentElement?.parentElement).toHaveClass('flex-wrap');
  });

  it('opens the queue on the record Undo took back', async () => {
    const last = answered(1);
    serve([last, row()], config(), {undoable: {assignment_id: last.assignment_id, decision_id: 'd1', leaves_included: false}});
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
    const {user} = renderPage({at: '&show=all&pdf=missing'});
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
    const {user} = renderPage();
    await heading('2 left');
    const queue = answerQueueOf('u1', 'p1', 'title_abstract', () => {
      throw new Error('the page made it');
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
    const {user} = renderPage();
    await screen.findByRole('button', {name: 'Start'});
    act(() => {
      answerQueueOf('u1', 'p1', 'title_abstract', () => {
        throw new Error('the page made it');
      }).answer(open.assignment_id, {decision: 'include'});
    });
    expect(await screen.findByText('Not saved: Barros 2022')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Retry'}));
    await waitFor(() => expect(tries).toBe(2));
  });

  describe('with nothing left', () => {
    it('has one button, for the first thing that waits, and shows every record', async () => {
      serve([answered(1), answered(2, {status: 'conflict'})], config(MANAGER));
      const {user} = renderPage();
      await user.click(await screen.findByRole('button', {name: 'Resolve 1 article'}));
      expect(address()).toBe('?tab=screening&screeningTab=second_look');
    });

    it('with nothing waiting it says done, and leads to the included reports', async () => {
      serve([answered(1), answered(2)]);
      renderPage();
      expect(await heading('You are done')).toBeInTheDocument();
      expect(await screen.findByRole('link', {name: 'Open included articles'})).toBeInTheDocument();
      expect(screen.queryByText(/possible duplicate|second person/)).toBeNull();
      expect(screen.queryByRole('button', {name: /^(Start|Continue|Resolve|Go to|Compare)/})).toBeNull();
      expect(titles()).toHaveLength(2);
    });

    it('names the possible duplicates that wait, with one button for a manager, and never says done', async () => {
      serve(
        [answered(1, {status: 'waiting'}), row({held_as_duplicate: true}), row({held_as_duplicate: true})],
        config(MANAGER),
      );
      const {user} = renderPage();
      expect(await screen.findByText('2 wait as possible duplicates.')).toBeInTheDocument();
      expect(await heading('None left')).toBeInTheDocument();
      expect(screen.queryByText(/done/i)).toBeNull();
      await user.click(screen.getByRole('button', {name: 'Compare duplicates'}));
      expect(address()).toBe('?tab=screening&screeningTab=duplicates');
    });

    it('tells a reviewer that a manager compares them', async () => {
      serve([answered(1), row({held_as_duplicate: true})]);
      renderPage();
      expect(await screen.findByText('1 waits as a possible duplicate. A manager compares them.')).toBeInTheDocument();
      expect(screen.queryByRole('button', {name: 'Compare duplicates'})).toBeNull();
    });

    const waitingRows = () => [
      row({status: 'waiting', my_decision: 'include'}),
      row({status: 'waiting', my_decision: 'include'}),
      row({status: 'waiting', my_decision: 'include', selected_elsewhere: true}),
    ];
    const member = (user_id: string, role: string, name: string) => ({user_id, role, user_full_name: name});

    it('names the colleague with exactly two who can screen, and never says what they have left', async () => {
      members.data = [member('u1', 'manager', 'Me'), member('u2', 'reviewer', 'Ana'), member('u3', 'viewer', 'Vi')];
      serve(waitingRows(), config({reviewer_count: 2}));
      renderPage();
      expect(await heading('You are done')).toBeInTheDocument();
      expect(await screen.findByText(/^2 wait until the answers of Ana count\. A new answer can take 5 minutes to count\.$/)).toBeInTheDocument();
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
      renderPage();
      expect(await screen.findByText(/^1 waits until the answer of a second person counts\./)).toBeInTheDocument();
      expect(screen.getByRole('heading', {level: 2, name: 'None left'})).toBeInTheDocument();
      expect(screen.queryByText(/done/i)).toBeNull();
    });

    it('does not say done while a changed answer is not saved', async () => {
      const last = answered(1, {status: 'waiting'});
      serve([last], config({reviewer_count: 2}));
      server.use(
        http.post(DECISIONS_URL, () => fail(500, 'INTERNAL_ERROR')),
        http.get(ASSIGNMENT_URL, () => fail(500, 'INTERNAL_ERROR')),
      );
      renderPage();
      await heading('You are done');
      act(() => {
        void answerQueueOf('u1', 'p1', 'title_abstract', () => {
          throw new Error('the page made it');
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
      renderPage();
      expect(await screen.findByText(/^2 wait until the answers of a second person count\./)).toBeInTheDocument();
    });

    it('reads again every minute while waiting, until there is something to resolve', async () => {
      vi.useFakeTimers({shouldAdvanceTime: true});
      serve([row({status: 'waiting', my_decision: 'include'})], config({reviewer_count: 2}));
      renderPage();
      expect(await screen.findByText(/^1 waits until the answer of a second person counts\./)).toBeInTheDocument();
      held.title = read([row({status: 'conflict', my_decision: 'include'})]);
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      expect(await screen.findByRole('button', {name: 'Resolve 1 article'})).toBeInTheDocument();
      expect(screen.queryByText(/second person/)).toBeNull();
      const reads = held.reads;
      await act(() => vi.advanceTimersByTimeAsync(61_000));
      expect(held.reads).toBe(reads);
    });
  });

  it('says new records after finishing, and left when a released copy is among them', async () => {
    const copy = row({held_as_duplicate: true});
    serve([answered(1), copy]);
    const done = renderPage();
    await heading('None left');
    done.unmount();
    clearAnswerQueues();

    serve([answered(1), copy, row(), row()]);
    const fresh = renderPage();
    expect(await heading('2 new')).toBeInTheDocument();
    fresh.unmount();
    clearAnswerQueues();

    serve([answered(1), row(), {...copy, held_as_duplicate: false}]);
    renderPage();
    expect(await heading('2 left')).toBeInTheDocument();
  });

  it('does not call an answer that was taken back a new record', async () => {
    const last = answered(1);
    serve([last]);
    const done = renderPage();
    await heading('You are done');
    done.unmount();
    clearAnswerQueues();

    serve([{...last, status: 'to_screen', my_decision: null, my_answered_at: null}]);
    renderPage();
    expect(await heading('1 left')).toBeInTheDocument();
  });

  it('shows the duplicate check to a manager only', async () => {
    const running = {records: 12, status: 'running'} as DuplicateCheckRead;
    serve([row()], config(MANAGER));
    const first = renderPage({check: running});
    expect(await screen.findByText(/12/)).toBeInTheDocument();
    first.unmount();
    const failed = renderPage({check: {records: 12, status: 'failed'} as DuplicateCheckRead});
    expect(await screen.findByRole('button', {name: 'Retry'})).toBeInTheDocument();
    failed.unmount();
    const stopped = renderPage({stopped: true});
    await stopped.user.click(await screen.findByRole('button', {name: 'Retry'}));
    expect(request.retry).toHaveBeenCalled();
    stopped.unmount();
    serve([row()], config());
    renderPage({check: running, stopped: true});
    await heading('1 left');
    expect(screen.queryByRole('button', {name: 'Retry'})).toBeNull();
  });

  it('shows that it loads', () => {
    serve([row()]);
    server.use(http.get(RECORDS_URL, () => new Promise<never>(() => {})));
    renderPage();
    expect(screen.getByRole('region', {busy: true})).toBeInTheDocument();
  });

  it('shows one line and Retry when the read fails', async () => {
    serve([row()]);
    let broken = true;
    server.use(
      http.get(RECORDS_URL, () => (broken ? fail(409, 'SCREENING_NOT_CONFIGURED') : ok(held.title))),
    );
    const {user} = renderPage();
    expect(await screen.findByText('Could not load the articles')).toBeInTheDocument();
    broken = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await heading('1 left')).toBeInTheDocument();
  });

  it('keeps the page when a panel view fails', async () => {
    serve([row()], config(MANAGER));
    server.use(http.get(POLICY_URL, () => fail(500, 'INTERNAL_ERROR')));
    renderPage({beside: <SetupView projectId="p1" config={config(MANAGER)} />});
    expect(await screen.findByText('Could not load who decides')).toBeInTheDocument();
    expect(await heading('1 left')).toBeInTheDocument();
  });
});
