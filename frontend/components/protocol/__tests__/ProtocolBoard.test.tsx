/**
 * The board over the real hook and the fake server, inside the body that chooses the view.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation, useNavigate} from 'react-router';
import {toast} from 'sonner';
import {describe, expect, it, onTestFinished, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

/** Every render of a field's control, by the field. */
const renders = vi.hoisted(() => [] as string[]);
vi.mock('@/hooks/protocol/useProtocolField', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/hooks/protocol/useProtocolField')>();
  return {
    useProtocolField: ((doc, key) => {
      renders.push(key);
      return original.useProtocolField(doc, key);
    }) as typeof original.useProtocolField,
  };
});

import {ProtocolBody} from '@/components/protocol/ProtocolBody';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {editsOf, type ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const LABELS = {
  population: 'Population',
  index_models: 'Index models',
  comparator_models: 'Comparators',
  outcomes: 'Outcomes',
  timing: 'Timing',
  setting_and_intended_use: 'Setting',
};
const COLUMNS = [...Object.values(LABELS), 'General criteria'];
const BOARD = '/projects/p1?tab=protocol&protocolTab=board';
const DOCUMENT = '/projects/p1?tab=protocol';

const probe = {
  doc: null as ProtocolDocumentApi | null,
  navigate: null as ReturnType<typeof useNavigate> | null,
  search: '',
};

function mount(values: Parameters<typeof protocolReadWith>[0] = {}, over: Partial<ProtocolRead> = {}) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers);
  const read = protocolReadWith(values, {labels: LABELS, ...over});
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  function Harness() {
    'use no memo'; // kept: the harness hands the test what it renders with
    probe.doc = useProtocolDocument('p1', read);
    probe.navigate = useNavigate();
    probe.search = useLocation().search;
    return <ProtocolBody doc={probe.doc} />;
  }
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[DOCUMENT, BOARD]} initialIndex={1}>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const edits = () => editsOf((probe.doc as ProtocolDocumentApi).form.getValues(), read);
  return {fake, read, edits};
}

const column = (name: string) => within(screen.getByRole('region', {name}));
/** The board's live region; dnd-kit's own, silent, comes after it in the page. */
const said = () => screen.getAllByRole('status')[0];
const moveButton = (name: string) => screen.getByRole('button', {name: `Move to… ${name}`});
const view = async (url: string) => act(async () => void (await probe.navigate?.(url)));
const saveOnBoard = async () => act(async () => void (await probe.doc?.save('')));
const POPULATION = {'picots.population.inclusion': ['Adults', 'Stroke']};

describe('ProtocolBoard', () => {
  it('shows seven named columns, each with Include and Exclude, over the values of the document', () => {
    mount({...POPULATION, 'eligibility_criteria.inclusion': ['In English']});
    const headings = screen.getAllByRole('heading', {level: 2});
    expect(headings).toHaveLength(7);
    COLUMNS.forEach((name, index) => {
      expect(screen.getByRole('region', {name})).toContainElement(headings[index]);
      const words = column(name).getAllByRole('heading', {level: 3}).map((heading) => heading.textContent);
      expect(words).toEqual([expect.stringMatching(/^Include/), expect.stringMatching(/^Exclude/)]);
    });
    expect(column('Population').getByRole('heading', {name: 'Include 2'})).toBeInTheDocument();
    expect(column('Population').getByDisplayValue('Stroke')).toBeInTheDocument();
    expect(column('General criteria').getByDisplayValue('In English')).toBeInTheDocument();
  });

  it('names the columns after the review type, as the server labels them', () => {
    mount({}, {labels: {...LABELS, index_models: 'Intervention', comparator_models: 'Control'}});
    expect(screen.getByRole('region', {name: 'Intervention'})).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Control'})).toBeInTheDocument();
  });

  it('shows the description, or that there is none', () => {
    mount({'picots.population.description': 'Adults after a stroke'});
    expect(column('Population').getByText('Adults after a stroke')).toBeInTheDocument();
    expect(column('Outcomes').getByText('Not described yet')).toBeInTheDocument();
    expect(column('General criteria').queryByText('Not described yet')).toBeNull();
  });

  it('marks a description an AI wrote, until a person changes it', () => {
    mount({'picots.population.description': 'Adults'}, {ai_fields: ['picots.population.description']});
    expect(column('Population').getByText('AI draft')).toBeInTheDocument();
    expect(screen.getAllByText('AI draft')).toHaveLength(1);
    act(() => probe.doc?.form.setValue('picots.population.description', 'Adults over 60'));
    expect(screen.queryByText('AI draft')).toBeNull();
    expect(column('Population').getByText('Adults over 60')).toBeInTheDocument();
  });

  it.each([
    [4000, 1],
    [3999, 0],
    [null, 0],
  ])('warns when the text for the AI is at its limit, and only then (%s characters)', (length, alerts) => {
    mount({}, {preview: length === null ? null : 'x'.repeat(length)});
    expect(screen.queryAllByRole('alert')).toHaveLength(alerts);
    if (alerts) expect(screen.getByRole('alert')).toHaveTextContent('Only the first 4,000 characters reach the AI.');
  });

  it('the warning follows a save made on the board', async () => {
    const {fake} = mount(POPULATION);
    server.use(
      http.patch('*/api/v1/projects/p1/protocol', () =>
        HttpResponse.json({ok: true, data: {...fake.read(), preview: 'x'.repeat(4000)}}),
      ),
    );
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.change(screen.getByDisplayValue('Stroke'), {target: {value: 'Stroke in adults'}});
    await saveOnBoard();
    expect(await screen.findByRole('alert')).toHaveTextContent('Only the first 4,000 characters reach the AI.');
  });

  it('adds, edits and removes a criterion as the document does', async () => {
    const {edits} = mount(POPULATION);
    await userEvent.click(column('Population').getByRole('button', {name: 'Add include criterion for Population'}));
    await userEvent.keyboard('Elderly{Enter}');
    expect(edits()['picots.population.inclusion']).toEqual(['Adults', 'Stroke', 'Elderly']);
    await userEvent.type(screen.getByDisplayValue('Adults'), ' only');
    await userEvent.click(screen.getByRole('button', {name: 'Remove item 2 from Population: Include'}));
    expect(edits()['picots.population.inclusion']).toEqual(['Adults only', 'Elderly']);
  });

  it('an edit made on the board is in the document, and the other way round, with no request in between', async () => {
    const {fake} = mount(POPULATION);
    fireEvent.change(screen.getByDisplayValue('Stroke'), {target: {value: 'Stroke, board'}});
    await view(DOCUMENT);
    fireEvent.change(screen.getByDisplayValue('Stroke, board'), {target: {value: 'Stroke, document'}});
    await view(BOARD);
    expect(screen.getByDisplayValue('Stroke, document')).toBeInTheDocument();
    expect(screen.getByRole('region', {name: 'Criteria by element'})).toBeInTheDocument();
    expect(fake.requests.filter((request) => request.method !== 'GET')).toEqual([]);
  });

  it('text in an open add row survives a change of view without a blur', async () => {
    mount(POPULATION);
    await userEvent.click(column('Population').getByRole('button', {name: 'Add exclude criterion for Population'}));
    await userEvent.keyboard('Children');
    await act(async () => void (await probe.navigate?.(-1)));
    expect(probe.search).toBe('?tab=protocol');
    expect(screen.getByDisplayValue('Children')).toHaveAccessibleName('Population: Exclude 1');
  });

  it('Move to… lists the other six elements and says the side does not change', async () => {
    mount(POPULATION);
    await userEvent.click(moveButton('Population: Include 2'));
    const menu = await screen.findByRole('menu');
    expect(within(menu).getByText('Move to, still under Include')).toBeInTheDocument();
    const items = within(menu).getAllByRole('menuitem');
    items.forEach((item, index) => expect(item).toHaveAccessibleName(COLUMNS[index + 1]));
    expect(items).toHaveLength(6);
  });

  it('moves by keyboard alone, says so and puts the focus on the moved criterion', async () => {
    const {edits} = mount(POPULATION);
    moveButton('Population: Include 2').focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('menu');
    await userEvent.keyboard('{Enter}');
    expect(said()).toHaveTextContent('Moved “Stroke” to Index models: Include');
    expect(edits()['picots.index_models.inclusion']).toEqual(['Stroke']);
    expect(edits()['picots.population.inclusion']).toEqual(['Adults']);
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    // Past the menu's own return of focus, which runs on a timeout.
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(moveButton('Index models: Include 1')).toHaveFocus();
  });

  it('keeps the focus on the moved criterion when its row is taken by the next one', async () => {
    mount(POPULATION);
    moveButton('Population: Include 1').focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('menu');
    await userEvent.keyboard('{ArrowDown}{Enter}');
    expect(said()).toHaveTextContent('Moved “Adults” to Comparators: Include');
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(moveButton('Comparators: Include 1')).toHaveFocus();
  });

  it('draws Move to… before Remove, and tabs in that order', async () => {
    mount(POPULATION);
    screen.getByDisplayValue('Stroke').focus();
    await userEvent.tab();
    expect(moveButton('Population: Include 2')).toHaveFocus();
    await userEvent.tab();
    expect(screen.getByRole('button', {name: 'Remove item 2 from Population: Include'})).toHaveFocus();
  });

  it('opens no tooltip on the focus a pointer move leaves', async () => {
    mount(POPULATION);
    await userEvent.click(moveButton('Population: Include 2'));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'Outcomes'}));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(moveButton('Outcomes: Include 1')).toHaveFocus();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  // jsdom cannot tell that focus moved by a keyboard menu is visible; that case is looked at in a browser.
  it('opens the tooltip when the keyboard reaches the button', async () => {
    mount(POPULATION);
    screen.getByDisplayValue('Stroke').focus();
    await userEvent.tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Move to…');
  });

  it('Escape in the menu gives the focus back to its button, and moves nothing', async () => {
    const {edits} = mount(POPULATION);
    moveButton('Population: Include 2').focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('menu');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    await waitFor(() => expect(moveButton('Population: Include 2')).toHaveFocus());
    expect(edits()).toEqual({});
  });

  it('announces the same sentence again when the same move is made twice', async () => {
    mount(POPULATION);
    const toOutcomes = async () => {
      await userEvent.click(moveButton('Population: Include 2'));
      await userEvent.click(await screen.findByRole('menuitem', {name: 'Outcomes'}));
    };
    await toOutcomes();
    const first = screen.getByText('Moved “Stroke” to Outcomes: Include');
    act(() => {
      probe.doc?.form.setValue('picots.outcomes.inclusion', []);
      probe.doc?.form.setValue('picots.population.inclusion', ['Adults', 'Stroke']);
    });
    await toOutcomes();
    // A new node inside the live region: a screen reader says it again.
    const second = screen.getByText('Moved “Stroke” to Outcomes: Include');
    expect(second).not.toBe(first);
    expect(said()).toContainElement(second);
  });

  it('scrolls an add row into view as it opens', async () => {
    mount(POPULATION);
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    onTestFinished(() => scrolled.mockRestore());
    await userEvent.click(column('Setting').getByRole('button', {name: 'Add include criterion for Setting'}));
    expect(scrolled.mock.contexts).toEqual([screen.getByRole('textbox', {name: 'Setting: Include'})]);
    expect(scrolled).toHaveBeenCalledWith({block: 'nearest', inline: 'nearest'});
  });

  it('an exclusion moves to an exclusion list', async () => {
    const {edits} = mount({'picots.population.exclusion': ['Children']});
    await userEvent.click(moveButton('Population: Exclude 1'));
    expect(await screen.findByText('Move to, still under Exclude')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('menuitem', {name: 'General criteria'}));
    expect(edits()).toEqual({'picots.population.exclusion': [], 'eligibility_criteria.exclusion': ['Children']});
    expect(said()).toHaveTextContent('Moved “Children” to General criteria: Exclude');
  });

  it('says so, in sight, when the destination already has the criterion, and moves nothing', async () => {
    const {edits} = mount({...POPULATION, 'picots.outcomes.inclusion': ['Stroke']});
    await userEvent.click(moveButton('Population: Include 2'));
    await userEvent.click(await screen.findByRole('menuitem', {name: 'Outcomes'}));
    expect(toast.info).toHaveBeenCalledWith('“Stroke” is already in Outcomes: Include. Nothing was moved.');
    expect(edits()).toEqual({});
    await waitFor(() => expect(moveButton('Population: Include 2')).toHaveFocus());
  });

  it('a blank row cannot be moved', () => {
    mount(POPULATION);
    fireEvent.change(screen.getByDisplayValue('Stroke'), {target: {value: '  '}});
    expect(moveButton('Population: Include 2')).toBeDisabled();
    expect(moveButton('Population: Include 1')).toBeEnabled();
  });

  it('a member who is not a manager reads the board and changes nothing', () => {
    mount({...POPULATION, 'picots.population.description': 'Adults'}, {can_edit: false});
    for (const box of screen.getAllByRole('textbox')) expect(box).toHaveAttribute('readonly');
    expect(screen.queryByRole('button', {name: /^(Move to|Add|Remove)/})).toBeNull();
    expect(column('Outcomes').getAllByText('Not specified')).toHaveLength(2);
    expect(column('Population').getByRole('group', {name: 'Population: Include'})).toBeInTheDocument();
  });

  it('the pane can be scrolled by keyboard and is named', () => {
    mount();
    expect(screen.getByRole('region', {name: 'Criteria by element'})).toHaveAttribute('tabindex', '0');
  });

  it('typing in one criterion does not render the other columns', async () => {
    mount({...POPULATION, 'picots.outcomes.inclusion': ['Death']});
    renders.length = 0;
    await userEvent.type(screen.getByDisplayValue('Stroke'), ' x');
    expect(renders.length).toBeGreaterThan(0);
    expect(new Set(renders)).toEqual(new Set(['picots.population.inclusion']));
  });
});
