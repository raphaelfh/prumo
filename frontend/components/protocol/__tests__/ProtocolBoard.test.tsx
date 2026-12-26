/**
 * The board over the real hook and the fake server, inside the body that chooses the view.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation, useNavigate} from 'react-router';
import {toast} from 'sonner';
import {describe, expect, it, onTestFinished, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn(), dismiss: vi.fn()}}));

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

import {removeButtonId} from '@/components/protocol/CriteriaField';
import {ProtocolBody} from '@/components/protocol/ProtocolBody';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {editsOf, type ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, framesOf, previousRead, protocolReadWith} from '@/test/helpers/protocolFixtures';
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
  return {fake, read, edits, queryClient};
}

const column = (name: string) => within(screen.getByRole('region', {name}));
/** What the last toast said: the one voice of a move. */
const said = () => vi.mocked(toast.success).mock.calls.at(-1)?.[0];
const moveButton = (name: string) => screen.getByRole('button', {name: `Move to… ${name}`});
const view = async (url: string) => act(async () => void (await probe.navigate?.(url)));
const saveOnBoard = async () => act(async () => void (await probe.doc?.save('')));
const POPULATION = {'picots.population.inclusion': ['Adults', 'Stroke']};

/** Past the menu's own return of focus and the frame the board waits for. */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 40)));
/** A move chosen with the mouse. */
async function pointerMove(name: string, to: string) {
  await userEvent.click(moveButton(name));
  await userEvent.click(await screen.findByRole('menuitem', {name: to}));
  await settle();
}
/** A move chosen with the keyboard: the first item of the menu. */
async function keyboardMove(name: string) {
  moveButton(name).focus();
  await userEvent.keyboard('{Enter}');
  await screen.findByRole('menu');
  await userEvent.keyboard('{Enter}');
  await settle();
}
/** The Undo of the last toast, pressed with the mouse or (`detail` 0) the keyboard. */
const undo = async (detail = 1) => {
  const options = vi.mocked(toast.success).mock.calls.at(-1)?.[1] as {action: {label: string; onClick(event: {detail: number}): void}};
  expect(options.action.label).toBe('Undo');
  act(() => options.action.onClick({detail}));
  await settle();
};
const THREE = {'picots.population.inclusion': ['Adults', 'Stroke', 'Elderly']};

describe('a move made with the pointer leaves the view where it is', () => {
  it.each([
    ['from a text box', true],
    ['from nowhere', false],
  ])('puts the focus on the row that took the place, without scrolling (%s)', async (_name, typing) => {
    mount(THREE);
    if (typing) await userEvent.click(screen.getByDisplayValue('Adults'));
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    onTestFinished(() => focus.mockRestore());
    await pointerMove('Population: Include 2', 'Outcomes');
    expect(moveButton('Population: Include 2')).toHaveFocus();
    expect(focus).toHaveBeenLastCalledWith({preventScroll: true});
  });

  it('puts the focus on the Add button of the side when no row takes the place', async () => {
    mount(THREE);
    await pointerMove('Population: Include 3', 'Outcomes');
    expect(column('Population').getByRole('button', {name: 'Add include criterion for Population'})).toHaveFocus();
  });

  // After typing, a browser counts the focus the page places as visible: the tooltip must still stay away.
  it('opens no tooltip after typing, though the browser calls the placed focus visible', async () => {
    mount(THREE);
    await userEvent.type(screen.getByDisplayValue('Adults'), '!');
    const matches = Element.prototype.matches;
    const visible = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector) {
      return selector === ':focus-visible' || matches.call(this, selector);
    });
    onTestFinished(() => visible.mockRestore());
    await pointerMove('Population: Include 2', 'Outcomes');
    expect(moveButton('Population: Include 2')).toHaveFocus();
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('follows the criterion when the keyboard moved it', async () => {
    mount(THREE);
    await keyboardMove('Population: Include 1');
    expect(moveButton('Index models: Include 1')).toHaveFocus();
  });
});

describe('the toast of a move', () => {
  it('says the move once, with Undo, and the board has no second voice', async () => {
    mount(THREE);
    await pointerMove('Population: Include 1', 'Outcomes');
    expect(toast.success).toHaveBeenLastCalledWith('Moved “Adults” to Outcomes: Include', expect.objectContaining({action: expect.anything()}));
    for (const region of screen.queryAllByRole('status')) expect(region).not.toHaveTextContent('Moved');
  });

  it('is one at a time: the next move replaces it, and is said even in the same words', async () => {
    mount(THREE);
    const ids = () => vi.mocked(toast.success).mock.calls.map((call) => (call[1] as {id: string}).id);
    vi.mocked(toast.success).mockClear();
    vi.mocked(toast.dismiss).mockClear();
    await pointerMove('Population: Include 1', 'Outcomes');
    await pointerMove('Population: Include 1', 'Outcomes');
    const [first, second] = ids();
    expect(second).not.toBe(first);
    expect(toast.dismiss).toHaveBeenLastCalledWith(first);
  });

  it.each([
    ['pointer', 1],
    ['keyboard', 0],
  ])('Undo puts the criterion back in its place and says so (%s)', async (_name, detail) => {
    const {edits} = mount(THREE);
    await pointerMove('Population: Include 2', 'Outcomes');
    await undo(detail);
    expect(edits()).toEqual({});
    expect(said()).toBe('Moved “Stroke” back to Population: Include');
    expect(vi.mocked(toast.success).mock.calls.at(-1)?.[1]).not.toHaveProperty('action');
    expect(moveButton('Population: Include 2')).toHaveFocus();
  });

  it('Undo keeps the place of a criterion that was never saved', async () => {
    const {edits} = mount(THREE);
    act(() => probe.doc?.form.setValue('picots.population.inclusion', ['New', 'Adults', 'Stroke', 'Elderly']));
    await pointerMove('Population: Include 1', 'Outcomes');
    await undo();
    expect(edits()['picots.population.inclusion']).toEqual(['New', 'Adults', 'Stroke', 'Elderly']);
  });

  it.each([
    ['reworded', ['Strokes']],
    ['removed', [] as string[]],
  ])('Undo of a criterion %s meanwhile says so and changes nothing', async (_name, now) => {
    const {edits} = mount(THREE);
    await pointerMove('Population: Include 2', 'Outcomes');
    act(() => probe.doc?.form.setValue('picots.outcomes.inclusion', now));
    const before = edits();
    vi.mocked(toast.info).mockClear();
    await undo();
    expect(toast.info).toHaveBeenLastCalledWith('“Stroke” is no longer in Outcomes: Include. Nothing was moved.');
    expect(edits()).toEqual(before);
  });

  it('goes with the board, so that no Undo is left over another view', async () => {
    mount(THREE);
    await pointerMove('Population: Include 1', 'Outcomes');
    const {id} = vi.mocked(toast.success).mock.calls.at(-1)?.[1] as {id: string};
    vi.mocked(toast.dismiss).mockClear();
    await view(DOCUMENT);
    expect(toast.dismiss).toHaveBeenCalledWith(id);
  });
});

describe('ProtocolBoard', () => {
  it('shows seven named columns, each with Include and Exclude, over the values of the document', () => {
    mount({...POPULATION, 'eligibility_criteria.inclusion': ['In English']});
    const [page, ...headings] = screen.getAllByRole('heading', {level: 2});
    expect(page).toHaveTextContent('Research question');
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

  it('counts the criteria of a side, not its blank rows', () => {
    mount(POPULATION);
    expect(column('Population').getByRole('heading', {name: 'Include 2'})).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue('Stroke'), {target: {value: '  '}});
    expect(column('Population').getByRole('heading', {name: 'Include 1'})).toBeInTheDocument();
  });

  // jsdom has no layout: the tops of the headings are measured in the browser.
  it('gives the column names one shared row, so a name on two lines keeps the lists aligned', () => {
    mount(POPULATION);
    for (const section of screen.getAllByRole('region').filter((region) => region.tagName === 'SECTION')) {
      expect(section).toHaveClass('grid', 'grid-rows-subgrid', 'row-span-2');
      expect(section.parentElement).toHaveClass('grid-rows-[auto_1fr]');
      expect(section.children).toHaveLength(2);
    }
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
    expect(said()).toBe('Moved “Stroke” to Index models: Include');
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
    expect(said()).toBe('Moved “Adults” to Comparators: Include');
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
    await pointerMove('Population: Include 1', 'Outcomes');
    expect(moveButton('Population: Include 1')).toHaveFocus();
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
    expect(said()).toBe('Moved “Children” to General criteria: Exclude');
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

describe('a board whose review type keeps elements waiting', () => {
  const scoping = framesOf('scoping', LABELS);
  const SCOPING = {review_type: 'scoping'} as const;
  const SHOWN = ['Population', 'Concept', 'Context', 'General criteria'];
  const ALL = ['Population', 'Concept', 'Comparators', 'Outcomes', 'Timing', 'Context', 'General criteria'];
  const drawn = () => within(screen.getByRole('region', {name: 'Criteria by element'})).getAllByRole('heading', {level: 2}).map((h) => h.textContent?.replace(/^[A-Z](?=[A-Z])/, ''));
  const toggle = () => screen.getByRole('button', {name: 'More details'});
  const otherSaves = async (context: ReturnType<typeof mount>, values: Record<string, string>, type: string) => {
    context.fake.externalWrite(values);
    act(() => void context.queryClient.setQueryData(protocolKeys.document('p1'), {...context.fake.read(), ...framesOf(type, LABELS)}));
    // The query tells its readers on a later tick.
    await screen.findByRole('region', {name: framesOf(type, LABELS).labels.index_models});
  };

  it('three elements and General, the rest behind More details; open, six in their usual order', async () => {
    mount(SCOPING, scoping);
    expect(drawn()).toEqual(SHOWN);
    expect(toggle()).toHaveAttribute('aria-expanded', 'false');
    expect(toggle().getAttribute('aria-controls')).toBe(screen.getByRole('region', {name: 'Criteria by element'}).id);
    await userEvent.click(toggle());
    expect(toggle()).toHaveAttribute('aria-expanded', 'true');
    expect(drawn()).toEqual(ALL);
    await userEvent.click(toggle());
    expect(drawn()).toEqual(SHOWN);
  });

  it('a waiting element that holds something is drawn, and a toggle is there only when one waits', () => {
    mount({...SCOPING, 'picots.outcomes.exclusion': ['Cost']}, scoping);
    expect(drawn()).toEqual(['Population', 'Concept', 'Outcomes', 'Context', 'General criteria']);
    expect(toggle()).toBeInTheDocument();
    cleanup();
    mount({...SCOPING, 'picots.outcomes.exclusion': ['Cost'], 'picots.timing.description': 'x', 'picots.comparator_models.description': 'y'}, scoping);
    expect(screen.queryByRole('button', {name: 'More details'})).toBeNull();
  });

  it('Move to… offers the drawn columns only', async () => {
    mount({...SCOPING, 'picots.population.inclusion': ['Adults']}, scoping);
    await userEvent.click(moveButton('Population: Include 1'));
    const items = (await screen.findAllByRole('menuitem')).map((item) => item.textContent?.replace(/^[A-Z](?=[A-Z])/, ''));
    expect(items).toEqual(['Concept', 'Context', 'General criteria']);
  });

  it('closing More details keeps a column that got a criterion', async () => {
    mount({...SCOPING, 'picots.population.inclusion': ['Adults']}, scoping);
    await userEvent.click(toggle());
    await pointerMove('Population: Include 1', 'Outcomes');
    await userEvent.click(toggle());
    expect(drawn()).toEqual(['Population', 'Concept', 'Outcomes', 'Context', 'General criteria']);
  });

  it('Undo of a move out of a column closed since opens it again', async () => {
    mount(SCOPING, scoping);
    await userEvent.click(toggle());
    await userEvent.click(column('Outcomes').getByRole('button', {name: 'Add include criterion for Outcomes'}));
    await userEvent.keyboard('Death{Enter}');
    await userEvent.click(column('Population').getByRole('button', {name: 'Add include criterion for Population'}));
    await pointerMove('Outcomes: Include 1', 'Population');
    await userEvent.click(toggle());
    expect(screen.queryByRole('region', {name: 'Outcomes'})).toBeNull();
    await undo();
    expect(column('Outcomes').getByDisplayValue('Death')).toBeInTheDocument();
  });

  it.each(['comparator_models', 'outcomes', 'timing'])('a column with the focus stays drawn when the waiting list changes (%s)', async (slot) => {
    const context = mount({review_type: 'other'});
    const name = LABELS[slot as keyof typeof LABELS];
    const add = column(name).getByRole('button', {name: `Add include criterion for ${name}`});
    act(() => add.focus());
    await otherSaves(context, SCOPING, 'scoping');
    expect(column(name).getByRole('button', {name: `Add include criterion for ${name}`})).toBe(add);
    expect(add).toHaveFocus();
    expect(drawn()).toEqual(['Population', 'Concept', name, 'Context', 'General criteria']);
  });

  it('the way back keeps the column and its focus, and the toggle goes', async () => {
    const context = mount(SCOPING, scoping);
    await userEvent.click(toggle());
    const add = column('Outcomes').getByRole('button', {name: 'Add include criterion for Outcomes'});
    act(() => add.focus());
    await otherSaves(context, {review_type: 'interventional'}, 'interventional');
    expect(column('Outcomes').getByRole('button', {name: 'Add include criterion for Outcomes'})).toBe(add);
    expect(add).toHaveFocus();
    expect(drawn()).toEqual(['Population', 'Index models', 'Comparators', 'Outcomes', 'Timing', 'Setting', 'General criteria']);
    expect(screen.queryByRole('button', {name: 'More details'})).toBeNull();
  });

  const addInclude = (name: string) => column(name).getByRole('button', {name: `Add include criterion for ${name}`});

  it('a focused X that removes its row leaves no hold: the empty column goes', async () => {
    const context = mount({review_type: 'other', 'picots.comparator_models.inclusion': ['Placebo']});
    await userEvent.click(document.getElementById(removeButtonId('picots.comparator_models.inclusion', 0)) as HTMLElement);
    act(() => probe.doc?.form.setValue('review_type', 'scoping'));
    await saveOnBoard();
    expect(context.fake.stored('review_type')).toBe('scoping');
    // The saved read names the elements its own way: Comparator, Outcomes and Timing are the ones gone.
    expect(drawn().slice(1)).toEqual(SHOWN.slice(1));
  });

  it('a window that loses the focus keeps the hold', async () => {
    const context = mount({review_type: 'other'});
    const add = addInclude('Outcomes');
    act(() => add.focus());
    fireEvent.focusOut(add);
    await otherSaves(context, SCOPING, 'scoping');
    expect(addInclude('Outcomes')).toBe(add);
    fireEvent.focusIn(add);
    expect(add).toHaveFocus();
  });

  it('a textarea with a caret keeps the focus and the selection', async () => {
    const context = mount({review_type: 'other', 'picots.comparator_models.inclusion': ['Placebo tablets']});
    const box = screen.getByDisplayValue('Placebo tablets') as HTMLTextAreaElement;
    act(() => box.focus());
    box.setSelectionRange(2, 5);
    await otherSaves(context, SCOPING, 'scoping');
    expect(screen.getByDisplayValue('Placebo tablets')).toBe(box);
    expect(box).toHaveFocus();
    expect([box.selectionStart, box.selectionEnd]).toEqual([2, 5]);
  });

  it('Add moves the focus inside the column and keeps the hold', async () => {
    const context = mount({review_type: 'other'});
    act(() => addInclude('Outcomes').focus());
    await userEvent.keyboard('{Enter}');
    const row = document.activeElement as HTMLElement;
    expect(row).toHaveAttribute('data-add-row');
    await otherSaves(context, SCOPING, 'scoping');
    expect(row).toBeInTheDocument();
    expect(row).toHaveFocus();
  });

  it('an open Move to menu keeps its column', async () => {
    const context = mount({review_type: 'other', 'picots.comparator_models.inclusion': ['Placebo']});
    await userEvent.click(moveButton('Comparators: Include 1'));
    const menu = await screen.findByRole('menu');
    context.fake.externalWrite(SCOPING);
    act(() => void context.queryClient.setQueryData(protocolKeys.document('p1'), {...context.fake.read(), ...scoping}));
    await waitFor(() => expect(within(menu).queryByRole('menuitem', {name: /Outcomes/})).toBeNull());
    expect(menu).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await settle();
    expect(moveButton('Comparators: Include 1')).toHaveFocus();
  });

  it('a column filled by another save stays behind the toggle, which counts it', async () => {
    const context = mount(SCOPING, scoping);
    context.fake.externalWrite({'picots.outcomes.exclusion': ['Cost']});
    act(() => void context.queryClient.setQueryData(protocolKeys.document('p1'), {...context.fake.read(), ...scoping}));
    const counted = await screen.findByRole('button', {name: 'More details (1 filled)'});
    expect(drawn()).toEqual(SHOWN);
    await userEvent.click(counted);
    expect(drawn()).toEqual(ALL);
    expect(counted).toHaveAccessibleName('More details');
  });

  it('a reader has the toggle too', async () => {
    mount(SCOPING, {...scoping, can_edit: false});
    await userEvent.click(toggle());
    expect(drawn()).toEqual(ALL);
  });

  it('no more_slots: as today', () => {
    mount({review_type: 'other'}, {...previousRead({labels: LABELS}), needs: [], unknown: 1} as never);
    expect(drawn()).toEqual(COLUMNS);
    expect(screen.queryByRole('button', {name: 'More details'})).toBeNull();
  });
});
