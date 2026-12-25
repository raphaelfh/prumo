/**
 * The Duplicates screen: one group at a time, answered by key or button. Real English
 * copy; MSW for the API. Sizes and scrolling need a layout, so the E2E checks them.
 */
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {MemoryRouter} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1', user: {id: 'u1'}})}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({
  useProjectMembers: () => ({data: [{user_id: 'u1', user_full_name: 'Ana'}]}),
}));

import {SidePanelSlot} from '@/components/layout/SidePanel';
import {DuplicatesView} from '@/components/screening/duplicates/DuplicatesView';
import {TooltipProvider} from '@/components/ui/tooltip';
import {HeaderActionsProvider, usePanelToggle} from '@/contexts/HeaderActionsContext';
import {SidebarProvider} from '@/contexts/SidebarContext';
import type {DuplicateCheck} from '@/hooks/screening/useDuplicates';
import {invalidateScreening} from '@/lib/query-keys/screening';
import type {
  DuplicateAnswerCreate,
  DuplicateCheckRead,
  DuplicateGroupRead,
  DuplicateRemovedRead,
} from '@/services/duplicateGroupsService';
import {group, groupCopy} from '@/test/helpers/duplicateGroups';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';
import {server} from '@/test/mocks/server';

const BASE = '*/api/v1/projects/:projectId/duplicates';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const fail = (status: number, code: string, details?: unknown) =>
  HttpResponse.json({ok: false, error: {code, message: code, details}}, {status});

const PAIR = group('k1', [groupCopy('a1', {doi: '10.1/x', ingestion_source: 'RIS'})]);
const THROUGH = {article_id: 'b2', title: 'Title b2', removed: false};
const THREE = group('k2', ['b2', groupCopy('c2', {title: 'Another title', direct: false, joined_through: THROUGH})]);
const LAST = group('k3', ['a3']);

type Sent = DuplicateAnswerCreate & {confirmed?: string[]};

function serve(groups: DuplicateGroupRead[]) {
  const api = {
    groups,
    reads: 0,
    answers: [] as Sent[],
    undos: [] as string[][],
    /** What the next answers get, in order; past the end, the group leaves the list. */
    replies: [] as (() => Response | Promise<Response>)[],
  };
  server.use(
    http.get(`${BASE}/groups`, ({request}) => {
      api.reads += 1;
      const article = new URL(request.url).searchParams.get('article');
      const at = article ? api.groups.findIndex((g) => g.copies.some((c) => c.article_id === article)) : 0;
      const offset = Math.max(at, 0);
      return ok({total: api.groups.length, offset, groups: api.groups.slice(offset)});
    }),
    http.post(`${BASE}/answers`, async ({request}) => {
      const body = (await request.json()) as Sent;
      api.answers.push(body);
      const reply = api.replies.shift();
      if (reply) return reply();
      api.groups = api.groups.filter((g) => g.version !== body.version);
      return ok({verdict_ids: ['v1'], removed: body.same.length, enrolled_kept: 0, remaining: []});
    }),
    http.post(`${BASE}/undo`, async ({request}) => {
      api.undos.push(((await request.json()) as {verdict_ids: string[]}).verdict_ids);
      return ok({written: 1});
    }),
  );
  return api;
}

const DONE: DuplicateCheckRead = {status: 'done', finished_at: '2026-10-01T10:00:00Z', records: 8, outdated: false};
function check(read: Partial<DuplicateCheckRead> | null = {}, over: Partial<DuplicateCheck> = {}): DuplicateCheck {
  return {
    status: read ? {check: {...DONE, ...read}, groups: 1, removed: 0} : undefined,
    requesting: false,
    requestFailed: false,
    stopped: false,
    request: vi.fn(),
    retry: vi.fn(),
    ...over,
  };
}

const Toggle = () => <>{usePanelToggle()}</>;

function show(checked = check(), path = '/projects/p1') {
  const {wrapper: Query, queryClient} = createQueryWrapper();
  const tree = (now: DuplicateCheck): ReactNode => (
    <Query>
      <TooltipProvider>
        <SidebarProvider>
          <MemoryRouter initialEntries={[path]}>
            <HeaderActionsProvider>
              <div>
                <Toggle />
                <main>
                  <DuplicatesView projectId="p1" check={now} />
                </main>
                <SidePanelSlot />
              </div>
            </HeaderActionsProvider>
          </MemoryRouter>
        </SidebarProvider>
      </TooltipProvider>
    </Query>
  );
  const view = render(tree(checked));
  return {queryClient, rerender: (now: DuplicateCheck) => view.rerender(tree(now))};
}

// The guard reads the clock: `quiet` lets its time pass.
let skipped = 0;
const quiet = () => {
  skipped += 1000;
};
const press = (key: string, init: object = {}) => fireEvent.keyDown(window, {key, ...init});
const place = () => screen.findByRole('heading', {level: 2, name: /^Group/});
const onGroup = (n: number, of: number) => screen.findByRole('heading', {level: 2, name: `Group ${n} of ${of}`});
const button = (name: string | RegExp) => screen.getByRole('button', {name});
const said = () => screen.getByRole('status').textContent;
const tick = (n: number) => screen.getByRole('checkbox', {name: `Same as the kept one, copy ${n}`});
const matchMedia = window.matchMedia;
const COVER = '(max-width: 799px), (max-height: 500px) and (pointer: coarse)';
const cover = () => {
  window.matchMedia = (query) => ({...matchMedia(query), matches: query === COVER}) as MediaQueryList;
};

beforeEach(() => {
  localStorage.clear();
  skipped = 0;
  const now = performance.now.bind(performance);
  vi.spyOn(performance, 'now').mockImplementation(() => now() + skipped);
});
afterEach(() => {
  vi.restoreAllMocks();
  window.matchMedia = matchMedia;
});

/** A screen at rest on its first group. */
async function start(groups: DuplicateGroupRead[], path?: string) {
  const api = serve(groups);
  const view = show(check(), path);
  await place();
  quiet();
  return {api, ...view};
}

describe('DuplicatesView: a pair', () => {
  it('asks one question, with Different on the left and Same record on the right, both neutral', async () => {
    await start([PAIR]);
    expect(screen.getByText('Is this the same record twice? The copy marked Kept stays.')).toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).toBeNull();
    const [different, same] = [button('Different'), button('Same record')];
    expect(different.compareDocumentPosition(same)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(different.className).toContain('border-input bg-background');
    expect(same.className).toContain('border-input bg-background');
  });

  it('S removes the copy, says so once and shows the next group', async () => {
    const {api} = await start([PAIR, LAST]);
    press('s');
    await onGroup(1, 1);
    expect(api.answers).toEqual([{version: 'v-k1', kept_article_id: 'k1', same: ['a1'], different: []}]);
    expect(said()).toBe('1 removed. Next: Title k3, 2 copies.');
    expect(screen.getByRole('group', {name: 'Kept, PubMed'})).toBeInTheDocument();
  });

  it('D sets the copy apart', async () => {
    const {api} = await start([PAIR]);
    press('d');
    expect(await screen.findByText('No duplicates to compare.')).toBeInTheDocument();
    expect(api.answers[0]).toMatchObject({same: [], different: ['a1']});
    expect(screen.queryByRole('button', {name: 'Different'})).toBeNull();
    // The last answer can still be taken back.
    expect(button('Undo')).toBeEnabled();
  });

  it('says that it looks like a removed record, though a pair has no ticks', async () => {
    const through = {article_id: 'x', title: 'Old copy', removed: true};
    await start([group('k1', [groupCopy('a1', {direct: false, joined_through: through})])]);
    expect(screen.getByText("Looks like 'Old copy', already removed, not like the kept one")).toBeInTheDocument();
  });
});

describe('DuplicatesView: three or more', () => {
  it('starts with the direct copies ticked, says why another is not, and names every tick', async () => {
    await start([THREE]);
    expect(screen.getByText('Which of these are the kept record?')).toBeInTheDocument();
    expect(tick(2)).toBeChecked();
    expect(tick(3)).not.toBeChecked();
    expect(tick(3)).toHaveAccessibleDescription('Looks like copy 2, not like the kept one');
    expect(button('Same record: remove 1. 1 more to compare')).toBeEnabled();
    expect(button('None is the same')).toBeEnabled();
  });

  it('a digit ticks its copy, and S sends what is ticked and what was unticked by hand', async () => {
    const {api} = await start([THREE]);
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    press('3');
    expect(tick(3)).toBeChecked();
    expect(scrolled.mock.contexts[0]).toBe(screen.getByRole('group', {name: 'Copy 3, PubMed'}));
    // A copy taller than the window is "in view" with its tick above it.
    expect(scrolled.mock.contexts[1]).toBe(tick(3));
    press('2');
    press('2', {repeat: true});
    press('9');
    expect(tick(2)).not.toBeChecked();
    press('s');
    await waitFor(() => expect(api.answers).toHaveLength(1));
    expect(api.answers[0]).toMatchObject({same: ['c2'], different: ['b2']});
  });

  it('S is off with nothing ticked, by key too', async () => {
    const {api} = await start([THREE]);
    press('2');
    expect(button('Same record')).toBeDisabled();
    press('s');
    press('d');
    await waitFor(() => expect(api.answers).toHaveLength(1));
    expect(api.answers[0]).toMatchObject({same: [], different: ['b2', 'c2']});
  });

  it('keeps the ticks through a refetch of the same version, and drops them with the group', async () => {
    const {api, queryClient} = await start([THREE, LAST]);
    press('3');
    const before = api.reads;
    await act(() => invalidateScreening(queryClient, 'p1'));
    await waitFor(() => expect(api.reads).toBeGreaterThan(before));
    expect(tick(3)).toBeChecked();

    press('j');
    await onGroup(2, 2);
    press('k');
    await onGroup(1, 2);
    expect(tick(3)).not.toBeChecked();
  });

  it('shows work, an earlier answer of mine, and what is asked next', async () => {
    const mine = {at: '2026-11-03T12:00:00Z', by_name: 'Ana'};
    await start([
      {
        ...group('k2', [
          groupCopy('b2', {told_apart: mine, work: 'full_text'}),
          groupCopy('c2', {selected: true, in_study: true}),
        ]),
        more: 10,
      },
    ]);
    const second = within(screen.getByRole('group', {name: 'Copy 2, PubMed'}));
    expect(second.getByText('You said different on 3 Nov')).toBeInTheDocument();
    expect(second.getByText('Has full-text answers')).toBeInTheDocument();
    const third = within(screen.getByRole('group', {name: 'Copy 3, PubMed'}));
    expect(third.getByText('Selected outside this review')).toBeInTheDocument();
    expect(third.getByText('In a study')).toBeInTheDocument();
    expect(screen.getByText('10 more copies are asked next.')).toBeInTheDocument();
  });
});

describe('DuplicatesView: the copies', () => {
  it('names each value by its field, and folds an equal row into one line', async () => {
    await start([PAIR]);
    const copy = within(screen.getByRole('group', {name: 'Copy 2, RIS'}));
    expect(copy.getAllByRole('term').map((node) => node.textContent)).toEqual(['Title', 'DOI', 'Source']);
    expect(copy.getAllByRole('definition').map((node) => node.textContent)).toEqual(['Title a1', '10.1/x', 'RIS']);
    const kept = within(screen.getByRole('group', {name: 'Kept, PubMed'}));
    expect(kept.getAllByRole('definition').map((node) => node.textContent)).toEqual(['Title k1', 'None', 'PubMed']);
    expect(within(screen.getByRole('list', {name: 'The same in all copies'})).getByText('Lancet')).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Copies to compare'})).toHaveAttribute('tabindex', '0');
  });

  it('under 800, a card shows only its own differing rows, and nothing scrolls sideways', async () => {
    cover();
    await start([group('k2', [groupCopy('b2', {title: 'Title k2', doi: '10.1/x'}), groupCopy('c2', {title: 'Title k2', pmid: '7'})])]);
    const terms = (name: string) =>
      within(screen.getByRole('group', {name})).getAllByRole('term').map((node) => node.textContent);
    expect(terms('Kept, PubMed')).toEqual(['DOI', 'PMID']);
    expect(terms('Copy 2, PubMed')).toEqual(['DOI']);
    expect(terms('Copy 3, PubMed')).toEqual(['PMID']);
    expect(screen.queryByRole('region', {name: 'Copies to compare'})).toBeNull();
  });
});

describe('DuplicatesView: under 800, the Same button', () => {
  it('keeps its whole name, and shows beside it what does not fit', async () => {
    cover();
    await start([THREE]);
    expect(button('Same record: remove 1. 1 more to compare')).toHaveTextContent(/^Same record: remove 1S?$/);
    expect(screen.getByText('1 more to compare')).toBeInTheDocument();
  });
});

describe('DuplicatesView: one press, one group', () => {
  it('a double S answers one group, with the call open and after it returned', async () => {
    const {api} = await start([PAIR, LAST]);
    let release = () => {};
    api.replies.push(
      () =>
        new Promise<Response>((resolve) => {
          release = () => {
            api.groups = [LAST];
            resolve(ok({verdict_ids: ['v1'], removed: 1, enrolled_kept: 0, remaining: []}));
          };
        }),
    );
    press('s');
    press('s');
    await waitFor(() => expect(button('Same record')).toBeDisabled());
    quiet();
    press('s');
    press('d');
    // Neither moves nor takes back while it is being saved.
    press('j');
    press('u');
    expect(screen.getByRole('heading', {level: 2})).toHaveTextContent('Group 1 of 2');
    expect(button('Next group')).toBeDisabled();
    release();
    await onGroup(1, 1);
    await waitFor(() => expect(button('Same record')).toBeEnabled());
    press('s');
    fireEvent.click(button('Same record'));
    fireEvent.click(button('Different'));
    expect(api.answers).toHaveLength(1);
    quiet();
    press('s', {repeat: true});
    expect(api.answers).toHaveLength(1);
    press('s');
    await waitFor(() => expect(api.answers).toHaveLength(2));
  });

  it('a double click answers one group', async () => {
    const {api} = await start([PAIR, LAST]);
    await userEvent.setup().dblClick(button('Same record'));
    await onGroup(1, 1);
    expect(api.answers).toHaveLength(1);
  });

  it('the next group shows from its top, and a refetch leaves the scroll alone', async () => {
    const {api, queryClient} = await start([PAIR, LAST]);
    const scroller = screen.getByRole('heading', {level: 2}).closest('.overflow-y-auto') as HTMLElement;
    scroller.scrollTop = 300;
    const before = api.reads;
    await act(() => invalidateScreening(queryClient, 'p1'));
    await waitFor(() => expect(api.reads).toBeGreaterThan(before));
    expect(scroller.scrollTop).toBe(300);
    press('s');
    await onGroup(1, 1);
    expect(scroller.scrollTop).toBe(0);
  });

  it('the focus goes to the heading with an answer by button', async () => {
    await start([PAIR, LAST]);
    await userEvent.setup().click(button('Different'));
    expect(await onGroup(1, 1)).toHaveFocus();
    expect(said()).toBe('Saved. Next: Title k3, 2 copies.');
  });
});

describe('DuplicatesView: Undo and moving', () => {
  it('U takes the last answer back and shows its group', async () => {
    const {api} = await start([PAIR, LAST]);
    press('s');
    await onGroup(1, 1);
    await waitFor(() => expect(button('Undo')).toBeEnabled());
    api.groups = [LAST, PAIR];
    press('u');
    await onGroup(2, 2);
    expect(api.undos).toEqual([['v1']]);
    expect(said()).toBe('Undone.');
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  it('offers no Undo when nothing new was said', async () => {
    const {api} = await start([PAIR, LAST]);
    api.replies.push(() => {
      api.groups = [LAST];
      return ok({verdict_ids: [], removed: 0, enrolled_kept: 0, remaining: []});
    });
    press('d');
    await onGroup(1, 1);
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  it('says that an Undo is closed, and stops offering it', async () => {
    const {api} = await start([PAIR, LAST]);
    press('s');
    await onGroup(1, 1);
    await waitFor(() => expect(button('Undo')).toBeEnabled());
    server.use(http.post(`${BASE}/undo`, () => fail(409, 'DUPLICATE_UNDO_CLOSED')));
    await userEvent.setup().click(button('Undo'));
    await waitFor(() => expect(said()).toBe('This can no longer be undone: something changed since.'));
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
    expect(api.undos).toEqual([]);
  });

  it('opens at the group of ?article=, and at the first for an unknown one', async () => {
    await start([PAIR, THREE], '/projects/p1?article=c2');
    expect(await onGroup(2, 2)).toBeInTheDocument();
    expect(button('Next group')).toBeDisabled();
    await userEvent.setup().click(button('Previous group'));
    await onGroup(1, 2);
  });

  it('falls to the first group for an unknown ?article=', async () => {
    await start([PAIR, THREE], '/projects/p1?article=gone');
    await onGroup(1, 2);
  });
});

describe('DuplicatesView: refusals', () => {
  it('a changed group saves nothing, is said once, and the new one shows', async () => {
    const {api} = await start([PAIR]);
    api.replies.push(() => {
      api.groups = [{...THREE, copies: [PAIR.copies[0], ...THREE.copies.slice(1)]}];
      return fail(409, 'DUPLICATE_GROUP_CHANGED');
    });
    press('s');
    expect(await screen.findByText('Which of these are the kept record?')).toBeInTheDocument();
    expect(said()).toBe('This group changed. Nothing was saved.');
    expect(screen.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  const confirmCopy = (id: string, over = {}) => ({
    article_id: id,
    title: `Title ${id}`,
    work: null,
    selected: false,
    in_study: false,
    ...over,
  });
  const needed = (copies: unknown[], kept_may_leave = false) => () =>
    fail(409, 'DUPLICATE_CONFIRM_NEEDED', {copies, kept_may_leave});

  it('asks before data leaves, and sends exactly the listed records', async () => {
    const {api} = await start([PAIR]);
    api.replies.push(
      needed([confirmCopy('k1', {work: 'extraction'}), confirmCopy('a1', {selected: true, in_study: true})], true),
    );
    press('s');
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText('Title a1')).toBeInTheDocument();
    expect(dialog.getByText('Selected outside this review, part of a study')).toBeInTheDocument();
    expect(dialog.getByText('Their data stays.')).toBeInTheDocument();
    expect(dialog.getByText('Title k1')).toBeInTheDocument();
    expect(
      dialog.getByText('The kept record may go to Second look and leave the included list until it is settled.'),
    ).toBeInTheDocument();
    quiet();
    press('d');
    expect(api.answers).toHaveLength(1);

    await userEvent.setup().click(dialog.getByRole('button', {name: 'Same record'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.answers[1]).toEqual({...api.answers[0], confirmed: ['k1', 'a1']});
  });

  it('Cancel saves nothing and keeps the group', async () => {
    const {api} = await start([PAIR]);
    api.replies.push(needed([confirmCopy('a1', {work: 'full_text'})]));
    press('s');
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.answers).toHaveLength(1);
    expect(screen.getByRole('heading', {level: 2})).toHaveFocus();
  });

  it('an empty list means that nothing needs confirming any more: it is sent again by itself', async () => {
    const {api} = await start([PAIR]);
    api.replies.push(needed([confirmCopy('a1', {work: 'full_text'})]), needed([]));
    press('s');
    const dialog = within(await screen.findByRole('dialog'));
    await userEvent.setup().click(dialog.getByRole('button', {name: 'Same record'}));
    expect(await screen.findByText('No duplicates to compare.')).toBeInTheDocument();
    expect(api.answers.map((body) => body.confirmed)).toEqual([undefined, ['a1'], []]);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('does not send an empty confirmation twice', async () => {
    const {api} = await start([PAIR]);
    api.replies.push(needed([]), needed([]));
    press('s');
    await waitFor(() => expect(said()).toBe('Confirm what this removes, then answer again.'));
    expect(api.answers).toHaveLength(1);
  });

  it('a failure keeps the group and the Undo of the answer before', async () => {
    const {api} = await start([PAIR, LAST]);
    press('s');
    await onGroup(1, 1);
    await waitFor(() => expect(button('Same record')).toBeEnabled());
    quiet();
    api.replies.push(() => fail(500, 'INTERNAL_ERROR'));
    press('s');
    await waitFor(() => expect(said()).toBe('Something went wrong. Try again.'));
    expect(button('Undo')).toBeEnabled();
    expect(screen.getByRole('heading', {level: 2})).toHaveTextContent('Group 1 of 1');
  });
});

describe('DuplicatesView: the panel', () => {
  it('Keys open pauses the keys, not the buttons', async () => {
    const {api} = await start([THREE, LAST]);
    const user = userEvent.setup();
    await user.click(button('Toggle side panel'));
    press('3');
    expect(tick(3)).toBeChecked();
    await user.click(button(/^Keys/));
    expect(screen.getByText('Answer keys wait while Keys is open. Esc closes it.')).toBeInTheDocument();
    press('3');
    press('s');
    press('j');
    expect(tick(3)).toBeChecked();
    expect(api.answers).toHaveLength(0);
    await user.click(button('Same record: remove 2'));
    await onGroup(1, 1);
    expect(api.answers).toHaveLength(1);
  });

  it('any view that covers the page pauses the keys', async () => {
    cover();
    const {api} = await start([PAIR]);
    await userEvent.setup().click(button('Toggle side panel'));
    press('d');
    press('Escape');
    press('s');
    await waitFor(() => expect(api.answers).toHaveLength(1));
    // The D pressed under the panel would have come first.
    expect(api.answers[0]).toMatchObject({same: ['a1'], different: []});
  });
});

describe('DuplicatesView: states', () => {
  const EMPTY = 'No duplicates to compare.';

  it.each([
    ['running', check({status: 'running', finished_at: null}), 'Checking 8 records for duplicates.', false],
    ['failed', check({status: 'failed'}), 'The duplicate check did not finish.', false],
    ['never', check({status: 'never', finished_at: null}, {requestFailed: true}), 'The duplicate check did not finish.', false],
    ['unreadable', check(null, {stopped: true}), 'Could not read the duplicate check.', false],
    ['done', check(), EMPTY, true],
  ])('with no groups and a check %s', async (_name, state, text, empty) => {
    const api = serve([]);
    show(state);
    await waitFor(() => expect(api.reads).toBe(1));
    expect(await screen.findByText(text)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByLabelText('Loading duplicates')).toBeNull());
    expect(screen.queryByText(EMPTY) !== null).toBe(empty);
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('shows the line of a check above the group', async () => {
    serve([PAIR]);
    show(check({status: 'running', finished_at: null}));
    await place();
    expect(screen.getByText('Checking 8 records for duplicates.')).toBeInTheDocument();
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('keeps one status region through loading, a failed list and Retry', async () => {
    serve([PAIR]);
    server.use(http.get(`${BASE}/groups`, () => fail(404, 'NOT_FOUND'), {once: true}));
    show();
    const region = screen.getByRole('status');
    expect(screen.getByLabelText('Loading duplicates')).toHaveAttribute('aria-busy', 'true');
    expect(await screen.findByText('Could not load duplicates')).toBeInTheDocument();
    expect(button('Toggle side panel')).toBeInTheDocument();
    await userEvent.setup().click(button('Try again'));
    await place();
    expect(screen.getByRole('status')).toBe(region);
  });

  it('is still read while a panel view covers the page', async () => {
    cover();
    serve([PAIR]);
    const {rerender} = show(check({status: 'running', finished_at: null}));
    await place();
    await userEvent.setup().click(button('Toggle side panel'));
    expect(document.querySelector('main')).toHaveAttribute('inert');
    rerender(check());
    expect(said()).toBe('Check finished. 1 group to compare.');
    expect(screen.getByRole('status').closest('[inert]')).toBeNull();
  });

  it('says that a check ended', async () => {
    serve([PAIR]);
    const {rerender} = show(check({status: 'running', finished_at: null}));
    await place();
    rerender(check());
    expect(said()).toBe('Check finished. 1 group to compare.');
  });
});

const removedRecord = (id: string, over: Partial<DuplicateRemovedRead['items'][number]> = {}) => ({
  article_id: id,
  title: `Removed ${id}`,
  ingestion_source: 'PUBMED',
  kept_article_id: 'k1',
  kept_title: 'Title k1',
  rule: 'doi_title' as const,
  removed_by_name: null,
  removed_at: '2026-10-03T10:00:00Z',
  ...over,
});

/** The removed list, a `size` page at a time; a Restore takes its record out. */
function serveRemoved(items: DuplicateRemovedRead['items'], size = 50) {
  const api = {
    items,
    restored: [] as string[],
    reads: 0,
    replies: [] as (() => Response | Promise<Response>)[],
  };
  server.use(
    http.get(`${BASE}/removed`, ({request}) => {
      api.reads += 1;
      const offset = Number(new URL(request.url).searchParams.get('offset'));
      return ok({total: api.items.length, items: api.items.slice(offset, offset + size)});
    }),
    http.post(`${BASE}/restore`, async ({request}) => {
      const {article_id: id} = (await request.json()) as {article_id: string};
      api.restored.push(id);
      const reply = api.replies.shift();
      if (reply) return reply();
      api.items = api.items.filter((item) => item.article_id !== id);
      return ok({verdict_id: `back-${id}`});
    }),
  );
  return api;
}

describe('DuplicatesView: Removed', () => {
  async function open(items: DuplicateRemovedRead['items'], size?: number) {
    const {api, ...view} = await start([PAIR]);
    const removed = serveRemoved(items, size);
    const user = userEvent.setup();
    await user.click(button('Toggle side panel'));
    await user.click(button(/^Removed/));
    const panel = within(screen.getByRole('complementary'));
    return {api, removed, user, panel, ...view};
  }
  const restoreOf = (panel: ReturnType<typeof within>, title: string) =>
    panel.getByRole('button', {name: 'Restore', description: title});

  it('says what was removed, from where, by which rule or person, and when', async () => {
    const {panel} = await open([
      removedRecord('r1'),
      removedRecord('r2', {rule: null, removed_by_name: 'Ana', ingestion_source: 'RIS'}),
    ]);
    const [first, second] = await panel.findAllByRole('listitem');
    expect(first).toHaveTextContent('Removed r1');
    expect(first).toHaveTextContent('PubMed');
    expect(first).toHaveTextContent('Same DOI');
    expect(first).toHaveTextContent('3 Oct');
    expect(second).toHaveTextContent('RIS');
    expect(second).toHaveTextContent('Ana');
    expect(second).not.toHaveTextContent('Same DOI');
  });

  it('says when nothing is removed', async () => {
    const {panel} = await open([]);
    expect(await panel.findByText('Nothing is removed.')).toBeInTheDocument();
  });

  it('shows more, a page at a time', async () => {
    const {panel, user} = await open([removedRecord('r1'), removedRecord('r2'), removedRecord('r3')], 2);
    expect(await panel.findAllByRole('listitem')).toHaveLength(2);
    await user.click(panel.getByRole('button', {name: 'Show more'}));
    await waitFor(() => expect(panel.getAllByRole('listitem')).toHaveLength(3));
    expect(panel.queryByRole('button', {name: 'Show more'})).toBeNull();
  });

  it('Show more by keyboard: the focus goes to the first row it brought', async () => {
    const {panel, user} = await open([removedRecord('r1'), removedRecord('r2'), removedRecord('r3')], 2);
    await panel.findAllByRole('listitem');
    panel.getByRole('button', {name: 'Show more'}).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(restoreOf(panel, 'Removed r3')).toHaveFocus());
  });

  it('shows a record once when a colleague removes another between two pages', async () => {
    const {panel, user, removed} = await open([removedRecord('r1'), removedRecord('r2'), removedRecord('r3')], 2);
    await panel.findAllByRole('listitem');
    removed.items = [removedRecord('r0'), ...removed.items];
    await user.click(panel.getByRole('button', {name: 'Show more'}));
    expect(await panel.findByText('Removed r3')).toBeInTheDocument();
    expect(panel.getAllByText('Removed r2')).toHaveLength(1);
  });

  it('asks for nothing while another view shows, and is read again when it is back', async () => {
    const {panel, user, removed} = await open([removedRecord('r1')]);
    await panel.findAllByRole('listitem');
    press('?', {shiftKey: true});
    const before = removed.reads;
    removed.items = [removedRecord('r0'), ...removed.items];
    await user.click(button('Same record'));
    expect(await screen.findByText('No duplicates to compare.')).toBeInTheDocument();
    expect(removed.reads).toBe(before);
    await user.click(panel.getByRole('button', {name: 'Keys'}));
    await user.click(await screen.findByRole('menuitemradio', {name: 'Removed'}));
    expect(await panel.findByText('Removed r0')).toBeInTheDocument();
  });

  it('an answer by key takes the focus from a Restore that goes off to the heading', async () => {
    const {panel, api} = await open([removedRecord('r1')]);
    await panel.findAllByRole('listitem');
    let release = () => {};
    api.replies.push(
      () =>
        new Promise<Response>((resolve) => {
          release = () => resolve(ok({verdict_ids: ['v1'], removed: 1, enrolled_kept: 0, remaining: []}));
        }),
    );
    restoreOf(panel, 'Removed r1').focus();
    quiet();
    press('s');
    await waitFor(() => expect(restoreOf(panel, 'Removed r1')).toBeDisabled());
    expect(panel.getByRole('heading', {name: 'Removed records'})).toHaveFocus();
    await waitFor(() => expect(api.answers).toHaveLength(1));
    release();
    await waitFor(() => expect(restoreOf(panel, 'Removed r1')).toBeEnabled());
  });

  it('Restore is off while on its way, then focuses the next row and offers Undo in the view', async () => {
    const {panel, user, api, removed} = await open([removedRecord('r1'), removedRecord('r2')]);
    await panel.findAllByRole('listitem');
    let release!: () => void;
    removed.replies.push(
      () =>
        new Promise((resolve) => {
          release = () => {
            removed.items = removed.items.filter((item) => item.article_id !== 'r1');
            resolve(ok({verdict_id: 'back-r1'}));
          };
        }),
    );
    await user.click(restoreOf(panel, 'Removed r1'));
    expect(restoreOf(panel, 'Removed r2')).toBeDisabled();
    quiet();
    press('s');
    await waitFor(() => expect(release).toBeTypeOf('function'));
    expect(api.answers).toHaveLength(0);
    act(() => release());

    await waitFor(() => expect(panel.getAllByRole('listitem')).toHaveLength(1));
    await waitFor(() => expect(restoreOf(panel, 'Removed r2')).toHaveFocus());
    expect(said()).toBe('Restored');
    await user.click(panel.getByRole('button', {name: 'Undo'}));
    await waitFor(() => expect(said()).toBe('Undone.'));
    expect(api.undos).toEqual([['back-r1']]);
    expect(panel.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  it('restores by keyboard, and the heading keeps the focus after the last row', async () => {
    const {panel, user} = await open([removedRecord('r1')]);
    await panel.findAllByRole('listitem');
    restoreOf(panel, 'Removed r1').focus();
    await user.keyboard('{Enter}');
    expect(await panel.findByText('Nothing is removed.')).toBeInTheDocument();
    await waitFor(() => expect(panel.getByRole('heading', {name: 'Removed records'})).toHaveFocus());
  });

  it('a record that is not removed anymore leaves the list, said once', async () => {
    const {panel, user, removed} = await open([removedRecord('r1'), removedRecord('r2')]);
    await panel.findAllByRole('listitem');
    removed.replies.push(() => {
      removed.items = removed.items.filter((item) => item.article_id !== 'r1');
      return fail(409, 'DUPLICATE_NOT_REMOVED');
    });
    await user.click(restoreOf(panel, 'Removed r1'));
    await waitFor(() => expect(panel.getAllByRole('listitem')).toHaveLength(1));
    expect(said()).toBe('This record is not removed anymore.');
    expect(screen.getAllByText('This record is not removed anymore.')).toHaveLength(2);
    expect(panel.queryByRole('button', {name: 'Undo'})).toBeNull();
  });

  it('keeps loading and failure inside the panel', async () => {
    await start([PAIR]);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(
        `${BASE}/removed`,
        async () => {
          await held;
          return fail(500, 'INTERNAL_ERROR');
        },
        {once: true},
      ),
    );
    const user = userEvent.setup();
    await user.click(button('Toggle side panel'));
    await user.click(button(/^Removed/));
    const panel = within(screen.getByRole('complementary'));
    expect(panel.getByLabelText('Loading removed records')).toHaveAttribute('aria-busy', 'true');
    release();
    expect(await panel.findByText('Could not load removed records')).toBeInTheDocument();
    expect(screen.getByRole('group', {name: 'Kept, PubMed'})).toBeInTheDocument();
    serveRemoved([removedRecord('r1')]);
    await user.click(panel.getByRole('button', {name: 'Try again'}));
    expect(await panel.findByText('Removed r1')).toBeInTheDocument();
  });
});

describe('DuplicatesView: ?', () => {
  it('opens Keys, which lists what the page binds', async () => {
    await start([PAIR]);
    press('?', {shiftKey: true});
    const panel = within(screen.getByRole('complementary'));
    expect(panel.getByText('Show the keys')).toBeInTheDocument();
    expect(screen.getByText('Answer keys wait while Keys is open. Esc closes it.')).toBeInTheDocument();
  });
});
