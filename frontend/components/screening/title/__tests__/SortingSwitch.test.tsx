/**
 * The person's own sorting as they meet it: what the home says of it, the switch in Setup, and what
 * the switch does to the records that follow. The real tab, queue and panel; only the API is mocked.
 */
import {cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()}),
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1', user: {id: 'u1'}})}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({useProjectMembers: () => ({data: []})}));
vi.mock('@/hooks/useProjectMemberRole', async () => (await import('@/test/helpers/memberRole')).memberRoleMock);
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));
vi.mock('@/services/articlesService', () => ({
  uploadArticleFile: vi.fn(),
  fetchMainFileInfo: vi.fn(async () => ({ok: true, data: null})),
}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <div data-testid="pdf" />}));

import {config, fail, MANAGER, ok, row, VIEWER} from '@/components/screening/__tests__/screening.fixtures';
import {reporting} from '@/lib/copy/reporting';
import {screeningAi} from '@/lib/copy/screeningAi';
import {screeningHome} from '@/lib/copy/screeningHome';
import {screeningKeys} from '@/lib/query-keys/screening';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningOrderRead} from '@/services/screeningService';
import {backend, client, FULL_TEXT, open, ORDER_URL, press, SCREENS, setupButton, setupPanel} from '@/test/helpers/screeningTab';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();

const NAME = 'Likely relevant first';
const SECTION = 'Title & abstract: sorting';
const sorting = (over: Partial<ScreeningOrderRead> = {}): ScreeningOrderRead => ({
  is_on: true,
  learned_at: null,
  learned_from: null,
  kept: 0,
  excluded: 0,
  ...over,
});
const SORTED = sorting({learned_at: '2026-12-28T10:00:00Z', learned_from: 1085, kept: 600, excluded: 500});

const orderRow = () => screen.queryByRole('button', {name: /^Reading order/});
const theSwitch = () => screen.findByRole('switch', {name: NAME});
const four = () =>
  Array.from({length: 4}, (_, n) =>
    row({article_id: `art${n}`, assignment_id: `a${n}`, queue_rank: n, title: `Record ${n}`, first_author: `Author${n}`}),
  );

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup(); // first: a screen still there would read again, in the next test
  clearAnswerQueues();
});

describe('the home', () => {
  it.each([
    [sorting({kept: 3, excluded: 5}), 'Random. Sorted after you keep 5 and exclude 5. So far: 3 kept, 5 excluded.'],
    [sorting({kept: 5, excluded: 1200}), 'Random for now. Sorted after one of your next answers.'],
    [SORTED, 'Likely relevant first, learned from 1,085 of your answers. No record is left out.'],
    // Fewer than 5 and 5 after an Undo: the order there is stays.
    [{...SORTED, kept: 4, learned_from: 10}, 'Likely relevant first, learned from 10 of your answers. No record is left out.'],
    [{...SORTED, is_on: false}, 'Random. Sorting is off.'],
  ])('says in which order this person reads: %j', async (order, text) => {
    backend().order = order;
    open();
    expect(await screen.findByRole('button', {name: `Reading order ${text}`})).toBeInTheDocument();
  });

  it('opens Setup from the row', async () => {
    backend().order = SORTED;
    open();
    await userEvent.click(await screen.findByRole('button', {name: /^Reading order/}));
    expect(await setupPanel()).toBeInTheDocument();
    expect(await theSwitch()).toBeChecked();
  });

  it('says so when an order was learned while the person was on another screen', async () => {
    const state = backend();
    state.order = sorting({kept: 5, excluded: 5});
    open();
    await screen.findByRole('button', {name: /^Reading order Random for now/});
    await userEvent.click(screen.getByRole('button', {name: /^All records/}));
    await SCREENS['all records']();
    state.order = SORTED;
    await userEvent.click(screen.getByRole('button', {name: /^Back/}));
    expect(await screen.findByRole('button', {name: /^Reading order Likely relevant first/})).toBeInTheDocument();
  });

  it('has no row with nothing left', async () => {
    const state = backend();
    state.order = SORTED;
    state.title = [row({status: 'included', my_decision: 'include'})];
    open();
    await screen.findByRole('button', {name: /^All records/});
    await waitFor(() => expect(state.orderReads).toBe(1));
    expect(orderRow()).toBeNull();
  });

  it('of full text has no row, and does not ask', async () => {
    const state = backend(config(FULL_TEXT));
    state.order = SORTED;
    open('screeningTab=full_text');
    await SCREENS['full text']();
    expect(screen.getByRole('button', {name: /^All records/})).toBeInTheDocument();
    expect(orderRow()).toBeNull();
    expect(state.orderReads).toBe(0);
  });
});

describe('Setup', () => {
  it.each(['title_abstract', 'full_text', 'duplicates'])('from %s has the same section', async (view) => {
    backend(config({...MANAGER, ...FULL_TEXT})).order = SORTED;
    open(`screeningTab=${view}`);
    await waitFor(() => expect(setupButton()).toBeEnabled());
    await userEvent.click(setupButton());
    const section = await within(await setupPanel()).findByRole('region', {name: SECTION});
    expect(within(section).getByRole('heading', {name: SECTION})).toBeInTheDocument();
    expect(within(section).getByRole('switch', {name: NAME})).toBeChecked();
    expect(within(section).getByRole('switch')).toHaveAccessibleDescription(screeningHome.sortingAbout);
  });

  it('a viewer has no row and no section, and does not ask', async () => {
    const state = backend(config({...VIEWER, ...FULL_TEXT}));
    state.order = SORTED;
    open('screeningTab=settings');
    await setupPanel();
    await screen.findByRole('button', {name: /^All records/});
    expect(screen.queryByRole('region', {name: SECTION})).toBeNull();
    expect(orderRow()).toBeNull();
    expect(state.orderReads).toBe(0);
  });

  it('with an API that does not sort there is no row, no section and no error', async () => {
    const state = backend();
    open('screeningTab=settings');
    await setupPanel();
    await waitFor(() => expect(state.orderReads).toBeGreaterThan(0));
    await screen.findByRole('button', {name: /^All records/});
    expect(screen.queryByRole('region', {name: SECTION})).toBeNull();
    expect(screen.queryByText('Could not load the sorting')).toBeNull();
    expect(orderRow()).toBeNull();
  });

  it('a read that fails has no row, and one line with Retry in Setup', async () => {
    const state = backend();
    let isDown = true;
    server.use(http.get(ORDER_URL, () => (isDown ? fail(500, 'INTERNAL_ERROR') : ok(SORTED))));
    open('screeningTab=settings');
    const setup = await setupPanel();
    expect(await within(setup).findByText('Could not load the sorting')).toBeInTheDocument();
    expect(orderRow()).toBeNull();
    expect(state.orderReads).toBe(0);
    isDown = false;
    await userEvent.click(within(setup).getByRole('button', {name: 'Retry'}));
    expect(await theSwitch()).toBeChecked();
    expect(orderRow()).toBeInTheDocument();
  });
});

describe('the switch', () => {
  /** Reading by a sorted list, with Setup open: 3, 1, 0, 2. */
  async function reading() {
    const state = backend();
    state.title = four();
    state.order = SORTED;
    state.places = {a3: 0, a1: 4, a0: 5, a2: 9};
    open('screeningTab=title_abstract&read=1');
    await screen.findByRole('heading', {name: 'Record 3'});
    await userEvent.click(setupButton());
    await setupPanel();
    return state;
  }

  it('off: the open record stays, and the next one is of the starting order', async () => {
    const state = await reading();
    const reads = state.recordReads.length;
    await userEvent.click(await theSwitch());
    await waitFor(() => expect(state.order!.is_on).toBe(false));
    await waitFor(() => expect(state.recordReads.length).toBeGreaterThan(reads));
    expect(await theSwitch()).not.toBeChecked();
    expect(screen.getByRole('heading', {name: 'Record 3'})).toBeInTheDocument();
    await userEvent.click(setupButton());
    await waitFor(() => expect(screen.queryByRole('switch')).toBeNull());
    press('j');
    expect(await screen.findByRole('heading', {name: 'Record 0'})).toBeInTheDocument();
  });

  it('waits while it saves, and shows what was chosen', async () => {
    const state = await reading();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let saves = 0;
    state.refuseOrder = async () => {
      saves += 1;
      await held;
      return null as never;
    };
    const found = await theSwitch();
    await userEvent.click(found);
    expect(found).not.toBeChecked();
    expect(found).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(found);
    expect(found).not.toBeChecked();
    release();
    await waitFor(() => expect(found).toHaveAttribute('aria-disabled', 'false'));
    expect(found).not.toBeChecked();
    expect(saves).toBe(1);
  });

  it('a read that began while it was saving does not put the old switch back', async () => {
    const state = await reading();
    const found = await theSwitch();
    let endRead = () => {};
    const readEnds = new Promise<void>((resolve) => (endRead = resolve));
    let late = 0;
    // As the read that follows an answer: it begins before the save is stored, and ends after it.
    state.refuseOrder = async () => {
      const before = state.order!;
      server.use(
        http.get(ORDER_URL, async () => {
          late += 1;
          await readEnds;
          return ok(before);
        }),
      );
      void client.invalidateQueries({queryKey: screeningKeys.order('p1')});
      await waitFor(() => expect(late).toBe(1));
      return null as never;
    };
    await userEvent.click(found);
    await waitFor(() => expect(found).toHaveAttribute('aria-disabled', 'false'));
    expect(found).not.toBeChecked();
    endRead();
    await waitFor(() => expect(client.isFetching({queryKey: screeningKeys.order('p1')})).toBe(0));
    expect(found).not.toBeChecked();
  });

  it('that is not saved goes back and says so, until it is', async () => {
    const state = await reading();
    state.refuseOrder = () => fail(500, 'INTERNAL_ERROR');
    await userEvent.click(await theSwitch());
    expect(await screen.findByRole('alert')).toHaveTextContent('Sorting was not changed. Try again.');
    expect(await theSwitch()).toBeChecked();
    state.refuseOrder = null;
    await userEvent.click(await theSwitch());
    await waitFor(() => expect(state.order!.is_on).toBe(false));
    await waitFor(() => expect(screen.queryByText('Sorting was not changed. Try again.')).toBeNull());
    expect(await theSwitch()).not.toBeChecked();
  });

  it('stored though its response was lost, says nothing false', async () => {
    const state = await reading();
    state.refuseOrder = () => {
      state.order = {...state.order!, is_on: false};
      return fail(500, 'INTERNAL_ERROR');
    };
    const reads = state.orderReads;
    await userEvent.click(await theSwitch());
    await waitFor(() => expect(state.orderReads).toBeGreaterThan(reads));
    await waitFor(async () => expect(await theSwitch()).not.toBeChecked());
    expect(screen.queryByText('Sorting was not changed. Try again.')).toBeNull();
  });

  it('works by keyboard, and keeps the focus while it saves', async () => {
    const state = await reading();
    const found = await theSwitch();
    found.focus();
    await userEvent.keyboard(' ');
    await waitFor(() => expect(state.order!.is_on).toBe(false));
    expect(found).toHaveFocus();
    await waitFor(() => expect(found).toHaveAttribute('aria-disabled', 'false'));
    await userEvent.keyboard(' ');
    await waitFor(() => expect(state.order!.is_on).toBe(true));
  });
});

it('no text of the sorting calls it AI, says that it is not, or speaks of a score, a filter or an end', () => {
  const texts = [
    ...Object.entries({...screeningHome, ...reporting}).filter(([key]) => /^(sorting|order|rowOrder|mOrder)/.test(key)),
    ['calibration', screeningAi.calibrationSortedNote],
  ] as [string, string][];
  expect(texts.length).toBeGreaterThan(12);
  for (const [key, text] of texts) {
    // Where the texts go, which is no claim about what the sorting is.
    const claims = text.replace('This sorting sends nothing to an AI model.', '');
    expect(claims, key).not.toMatch(/\bAI\b|artificial|\bscores?\b|\bstop|\bfilter|\bskip/i);
  }
});
