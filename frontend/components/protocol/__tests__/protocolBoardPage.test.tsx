/**
 * The board inside the page: what the bar and the notices do while it is on screen, and how a field
 * that only the document draws is reached from it.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation, useNavigate} from 'react-router';
import {useEffect, type ReactNode} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import {useProtocolDocument, useProtocolRead} from '@/hooks/protocol/useProtocolDocument';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {fieldId, PLAN_PREFIX, type ProtocolFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
import {createProtocolServer, protocolReadWith, sampleValue} from '@/test/helpers/protocolFixtures';
import {
  blocksStrategy,
  lostAnswer,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_URL,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const BOARD = '/projects/p1?tab=protocol&protocolTab=board';

/** The top bar's slot, drawn the way the shell draws it. */
function Slot() {
  return <div data-testid="slot">{useHeaderActions()}</div>;
}
const slot = () => within(screen.getByTestId('slot'));

const probe = {search: '', state: null as unknown, navigate: null as ReturnType<typeof useNavigate> | null};

/** The rail, as the shell navigates it. */
function Rail() {
  const go = useGuardedNavigate();
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    probe.navigate = navigate;
    probe.search = location.search;
    probe.state = location.state;
  });
  return (
    <>
      <button type="button" onClick={() => go(BOARD)}>
        board view
      </button>
      <button type="button" onClick={() => go('/projects/p1?tab=protocol')}>
        document view
      </button>
      <button type="button" onClick={() => go('/projects/p1?tab=extraction')}>
        extraction
      </button>
    </>
  );
}

/** Another place of the page that goes to a field, as a notice does. */
function AnotherField() {
  const {data} = useProtocolRead('p1');
  return data ? <GoToCriterion read={data} /> : null;
}
function GoToCriterion({read}: {read: ProtocolRead}) {
  const goTo = useGoToField(useProtocolDocument('p1', read));
  return (
    <button type="button" onClick={() => goTo('picots.outcomes.inclusion')}>
      go to a criterion
    </button>
  );
}

let client = new QueryClient();
// The document reads the strategy as it opens, which is where many of these tests end. A read still on
// its way would be answered, and counted, by the server of the next test.
afterEach(() => waitFor(() => expect(client.isFetching()).toBe(0)));

function mount(entry: string | {pathname: string; search: string; state: unknown} = BOARD, values: Parameters<typeof protocolReadWith>[0] = {}, read?: ProtocolRead, beside?: ReactNode) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers);
  if (read) server.use(http.get('*/api/v1/projects/p1/protocol', () => HttpResponse.json({ok: true, data: read})));
  client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <HeaderActionsProvider>
          <Slot />
          <ProtocolPage projectId="p1" projectName="Heart study" />
          <LeaveGuardDialog />
          <Rail />
          {beside}
        </HeaderActionsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return fake;
}

const pane = () => screen.queryByRole('region', {name: 'Criteria by element'});
const onBoard = () => screen.findByRole('region', {name: 'Criteria by element'});
const at = (key: ProtocolFieldKey) => waitFor(() => expect(document.activeElement?.id).toBe(fieldId(key)));
/** Something stored, so the page does not open on the start box. */
const WRITTEN = {'picots.outcomes.inclusion': ['Death']};
/** The next save is refused for this field. */
const refuse = (path: string[]) =>
  server.use(
    http.patch('*/api/v1/projects/p1/protocol', () =>
      HttpResponse.json(
        {ok: false, error: {code: 'VALIDATION_ERROR', message: 'no', details: {errors: [{type: 'value_error', loc: ['body', 'fields', ...path], msg: 'Refused'}]}}},
        {status: 422},
      ),
    ),
  );
/** A change on the board, saved from the bar. */
async function saveChange() {
  fireEvent.change(screen.getByDisplayValue('Death'), {target: {value: 'Mortality'}});
  await userEvent.click(slot().getByRole('button', {name: 'Save'}));
  await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));
}
const withState = (state: unknown) => ({pathname: '/projects/p1', search: '?tab=protocol&protocolTab=board', state});

describe('ProtocolPage on the board', () => {
  it('changing view with unsaved edits does not ask, from the board or back; leaving the tab does', async () => {
    mount(BOARD, WRITTEN);
    await onBoard();
    fireEvent.change(screen.getByDisplayValue('Death'), {target: {value: 'Mortality'}});
    await userEvent.click(screen.getByRole('button', {name: 'document view'}));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(pane()).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'board view'}));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByDisplayValue('Mortality')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', {name: 'extraction'}));
    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });

  it('the missing total opens the document at the field when the board does not show it', async () => {
    mount(`${BOARD}&section=methods`, WRITTEN);
    await onBoard();
    await userEvent.click(slot().getByRole('button', {name: /left$/}));
    await at('review_title');
    expect(pane()).toBeNull();
    expect(probe.search).toBe('?tab=protocol');
    expect(probe.state).toBeNull();
  });

  it('"N left" for a field of the document can be gone back from, to the board', async () => {
    mount(BOARD, WRITTEN);
    await onBoard();
    await userEvent.click(slot().getByRole('button', {name: /^\d+ left$/}));
    await waitFor(() => expect(pane()).toBeNull());
    await waitFor(() => expect(probe.state).toBeNull());
    await act(async () => void (await probe.navigate?.(-1)));
    await onBoard();
    expect(probe.search).toBe('?tab=protocol&protocolTab=board');
  });

  it('a field behind More details is reached from the board too', async () => {
    mount(BOARD, WRITTEN);
    refuse(['protocol_metadata', 'publication_plans']);
    await onBoard();
    await saveChange();
    await waitFor(() => expect(screen.getByLabelText('Publication plans')).toHaveFocus());
    expect(pane()).toBeNull();
    // The router replaces the entry in a transition, which may land after the focus.
    await waitFor(() => expect(probe.state).toBeNull());
  });

  it.each([{goToField: 'nope'}, {goToField: 7}, {goToField: 'toString'}])(
    'ignores a field name in the history that is no field of the page: %j',
    async (state) => {
      mount(withState(state), WRITTEN);
      await onBoard();
      await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
      expect(pane()).toBeInTheDocument();
      expect(document.body).toHaveFocus();
    },
  );

  it('a refused criteria list is reached on the board itself', async () => {
    mount(BOARD, WRITTEN);
    refuse(['picots', 'outcomes', 'inclusion']);
    await onBoard();
    await saveChange();
    await at('picots.outcomes.inclusion');
    expect(pane()).toBeInTheDocument();
  });

  it('an empty protocol opens on the start box at the board address, and Fill it in myself opens the document', async () => {
    mount(BOARD, {}, {...protocolReadWith({}), is_empty: true, is_unstarted: true});
    await userEvent.click(await screen.findByRole('button', {name: 'Fill it in myself'}));
    await at('protocol_metadata.review_question');
    expect(pane()).toBeNull();
    expect(probe.search).toBe('?tab=protocol');
  });

  it('a member who is not a manager sees the empty columns, not the start box', async () => {
    mount(BOARD, {}, {...protocolReadWith({}), can_edit: false, is_empty: true, is_unstarted: true});
    await onBoard();
    expect(screen.queryByRole('button', {name: 'Fill it in myself'})).toBeNull();
  });

  it('a clash found on the board is asked about above it', async () => {
    const fake = mount(BOARD, {...WRITTEN, 'eligibility_criteria.exclusion': ['Not in English']});
    await onBoard();
    fireEvent.change(screen.getByDisplayValue('Not in English'), {target: {value: 'Mine'}});
    fake.externalWrite({'picots.outcomes.inclusion': ['Falls'], 'eligibility_criteria.exclusion': ['Theirs']});
    await saveChange();
    await screen.findByRole('alert');
    const fields = screen.getByRole('list', {name: 'Fields that changed under you'});
    expect(fields).toHaveTextContent('outcomes: Include');
    expect(fields).toHaveTextContent('General criteria: Exclude');
    expect(pane()).toBeInTheDocument();
  });
});

describe('Go to field, from each view', () => {
  const VIEWS = [
    ['the document', '/projects/p1?tab=protocol'],
    ['the board', BOARD],
    ['Search', '/projects/p1?tab=protocol&protocolTab=search'],
  ] as const;
  const STRATEGY = () => strategyRead(blocksStrategy(word('asthma')));
  const PANEL = {name: 'Where and when to search'};
  /** Every needed field written but this one, which the missing total then goes to. */
  const without = (open: ProtocolFieldKey) =>
    Object.fromEntries(
      protocolReadWith({})
        .needs.map((need) => need.key as ProtocolFieldKey)
        .filter((key) => key !== open)
        .map((key) => [key, sampleValue(key)]),
    );
  const goToMissing = async () => userEvent.click(await slot().findByRole('button', {name: '1 left'}));
  const focused = (id: string) => waitFor(() => expect(document.activeElement?.id).toBe(id));
  function open(path: string, missing: ProtocolFieldKey, strategy: ReturnType<typeof STRATEGY> | null = STRATEGY()) {
    serveSearches(() => []);
    servePubmed();
    const api = serveStrategy(strategy);
    mount(path, without(missing), undefined, <AnotherField />);
    return api;
  }

  describe.each(VIEWS)('from the document, the board and Search: %s', (_, path) => {
    it('missing databases open the panel, with the focus in them', async () => {
      open(path, 'protocol_metadata.databases');
      await goToMissing();
      expect(await screen.findByRole('dialog', PANEL)).toBeInTheDocument();
      await focused(fieldId('protocol_metadata.databases', PLAN_PREFIX));
      expect(probe.search).toBe('?tab=protocol&protocolTab=search');
      // Taken once: a reload does not open it again.
      await waitFor(() => expect(probe.state).toBeNull());
    });

    it('a missing title is in the document, with the focus in it', async () => {
      open(path, 'review_title');
      await goToMissing();
      await at('review_title');
      expect(probe.search).toBe('?tab=protocol');
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  it.each([
    ['a limit of the strategy', 'protocol_metadata.search_date_from', 'Published from'],
    ['its languages', 'protocol_metadata.language_restrictions', 'English'],
    ['a rare field, behind More', 'protocol_metadata.published_search_url', 'Link to the search strategy'],
  ] as const)('the panel opens at %s', async (_, key, label) => {
    serveSearches(() => []);
    servePubmed();
    serveStrategy(STRATEGY());
    mount({pathname: '/projects/p1', search: '?tab=protocol&protocolTab=search', state: {goToField: key}}, WRITTEN);
    const panel = within(await screen.findByRole('dialog', PANEL));
    await focused(fieldId(key, PLAN_PREFIX));
    expect(panel.getByLabelText(label)).toHaveFocus();
  });

  it('a databases text the server refused opens the document', async () => {
    serveStrategy(STRATEGY());
    mount(BOARD, {...WRITTEN, 'protocol_metadata.databases': ['Embase']});
    refuse(['protocol_metadata', 'databases']);
    await onBoard();
    await saveChange();
    await at('protocol_metadata.databases');
    expect(probe.search).toBe('?tab=protocol');
    expect(screen.queryByRole('dialog', PANEL)).toBeNull();
  });

  describe('a missing strategy text, with Search never opened', () => {
    it('with a strategy on the server the Search view has the focus', async () => {
      open(BOARD, 'search_strategy');
      await onBoard();
      await goToMissing();
      const view = (await screen.findByRole('button', {name: 'Start over'})).closest('.overflow-y-auto');
      await waitFor(() => expect(view).toHaveFocus());
      expect(probe.search).toBe('?tab=protocol&protocolTab=search');
      expect(screen.queryByRole('dialog')).toBeNull();
      await waitFor(() => expect(probe.state).toBeNull());
    });

    it('without one the document has it, in the field', async () => {
      open(BOARD, 'search_strategy', null);
      await onBoard();
      await goToMissing();
      await at('search_strategy');
      expect(probe.search).toBe('?tab=protocol');
    });

    it('with a read that fails, the document too', async () => {
      open(BOARD, 'search_strategy');
      server.use(http.get(STRATEGY_URL, lostAnswer));
      await onBoard();
      await goToMissing();
      await at('search_strategy');
      expect(probe.search).toBe('?tab=protocol');
    });

    it.each([
      ['another address', async () => userEvent.click(screen.getByRole('button', {name: 'document view'}))],
      ['another field', async () => userEvent.click(screen.getByRole('button', {name: 'go to a criterion'}))],
    ])('an answer after the person moved on moves nobody: %s', async (what, moveOn) => {
      const api = open(BOARD, 'search_strategy');
      await onBoard();
      await screen.findByRole('button', {name: 'go to a criterion'});
      const release = api.hold();
      await goToMissing();
      await waitFor(() => expect(api.gets).toBe(1));
      await moveOn();
      const {search} = probe;
      const held = document.activeElement;
      await act(async () => release());
      await act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(probe.search).toBe(search);
      expect(search).toBe(what === 'another address' ? '?tab=protocol' : '?tab=protocol&protocolTab=board');
      expect(document.activeElement).toBe(held);
      expect(screen.queryByRole('button', {name: 'Start over'})).toBeNull();
    });
  });
});
