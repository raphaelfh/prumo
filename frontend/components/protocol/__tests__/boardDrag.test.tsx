/**
 * The drag of the board. jsdom has no layout, so which column is under the pointer is not asked here:
 * the drop is handed to the real onDragEnd. The press and the start of a drag are real events.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {MouseSensor, type DndContextProps, type DragEndEvent} from '@dnd-kit/core';
import {act, fireEvent, render, renderHook, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {createElement} from 'react';
import {toast} from 'sonner';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

/** What the board gave DndContext, which still runs. */
const dnd = vi.hoisted(() => ({props: null as unknown}));
vi.mock('@dnd-kit/core', async (importOriginal) => {
  const original = await importOriginal<typeof import('@dnd-kit/core')>();
  return {
    ...original,
    DndContext: (props: DndContextProps) => {
      'use no memo'; // kept: hands the test what it was rendered with
      dnd.props = props;
      return createElement(original.DndContext, props);
    },
  };
});

import {useBoardDrag} from '@/components/protocol/boardDrag';
import {ProtocolBoard} from '@/components/protocol/ProtocolBoard';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import type {ColumnId} from '@/lib/protocol/criteria';
import {editsOf, type ProtocolFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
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
const POP: ProtocolFieldKey = 'picots.population.inclusion';
const OUT: ProtocolFieldKey = 'picots.outcomes.inclusion';
const THREE = {[POP]: ['Adults', 'Stroke', 'Elderly']};

function mount(values: Parameters<typeof protocolReadWith>[0] = THREE, over: Partial<ProtocolRead> = {}) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers);
  const read = protocolReadWith(values, {labels: LABELS, ...over});
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const probe = {doc: null as ProtocolDocumentApi | null};
  function Harness() {
    'use no memo'; // kept: the harness hands the test what it renders with
    probe.doc = useProtocolDocument('p1', read);
    return <ProtocolBoard doc={probe.doc} />;
  }
  render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
  return {edits: () => editsOf((probe.doc as ProtocolDocumentApi).form.getValues(), read)};
}

const dropEvent = (fieldKey: ProtocolFieldKey, index: number, to: ColumnId | null) =>
  ({
    active: {id: `${fieldKey}#${index}`, data: {current: {fieldKey, index, text: 'x'}}},
    over: to && {id: to},
  }) as unknown as DragEndEvent;
const drop = (fieldKey: ProtocolFieldKey, index: number, to: ColumnId) =>
  act(() => (dnd.props as DndContextProps).onDragEnd?.(dropEvent(fieldKey, index, to)));
const box = (name: string) => screen.getByRole('textbox', {name}) as HTMLTextAreaElement;
/** The board's live region; dnd-kit's own, silent, comes after it in the page. */
const said = () => screen.getAllByRole('status')[0];
const grips = () => [...document.querySelectorAll<HTMLElement>('[data-grip]')];
/** Past the frame in which the board places the focus. */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 40)));
const press = (grip: HTMLElement) => fireEvent.mouseDown(grip, {clientX: 0, clientY: 0});
const pull = (x: number) => act(async () => void fireEvent.mouseMove(document, {clientX: x, clientY: 0}));
/** Ends a drag. dnd-kit swallows clicks for 50ms after one, which would reach the next test. */
const escape = () =>
  act(async () => {
    fireEvent.keyDown(document, {key: 'Escape', code: 'Escape'});
    await new Promise((resolve) => setTimeout(resolve, 60));
  });

describe('useBoardDrag', () => {
  it('dropping on a column moves the criterion there', () => {
    const onMove = vi.fn();
    const {result} = renderHook(() => useBoardDrag(onMove));
    result.current.onDragEnd(dropEvent(POP, 1, 'outcomes'));
    expect(onMove).toHaveBeenCalledWith(POP, 1, 'outcomes');
  });

  it('dropping outside, or on its own column, moves nothing', () => {
    const onMove = vi.fn();
    const {result} = renderHook(() => useBoardDrag(onMove));
    result.current.onDragEnd(dropEvent(POP, 1, null));
    result.current.onDragEnd(dropEvent(POP, 1, 'population'));
    expect(onMove).not.toHaveBeenCalled();
  });

  it('uses the mouse sensor alone, after 6px', () => {
    const {result} = renderHook(() => useBoardDrag(vi.fn()));
    expect(result.current.sensors).toEqual([{sensor: MouseSensor, options: {activationConstraint: {distance: 6}}}]);
  });
});

describe('the board', () => {
  it('has a grip that is no tab stop and is hidden from the accessibility tree', () => {
    mount();
    expect(grips()).toHaveLength(3);
    for (const grip of grips()) {
      expect(grip).toHaveAttribute('aria-hidden', 'true');
      expect(grip).not.toHaveAttribute('tabindex');
    }
  });

  it('has no grip for a member who is not a manager', () => {
    mount(THREE, {can_edit: false});
    expect(grips()).toHaveLength(0);
  });

  it('has no grip on a blank row', () => {
    mount({[POP]: ['Adults', 'Stroke']});
    fireEvent.change(box('Population: Include 2'), {target: {value: '  '}});
    expect(grips()).toHaveLength(1);
  });

  it('says the same sentence as the menu after a drop, and keeps the side', () => {
    const {edits} = mount({'picots.population.exclusion': ['Children']});
    drop('picots.population.exclusion', 0, 'outcomes');
    expect(edits()).toEqual({'picots.population.exclusion': [], 'picots.outcomes.exclusion': ['Children']});
    expect(said()).toHaveTextContent('Moved “Children” to Outcomes: Exclude');
  });

  it('leaves the focus where it was after a drop', async () => {
    mount();
    const elsewhere = screen.getByRole('button', {name: 'Add include criterion for Timing'});
    elsewhere.focus();
    drop(POP, 1, 'outcomes');
    await settle();
    expect(elsewhere).toHaveFocus();
  });

  it.each([
    ['the dragged one', 'Population: Include 1', 'Outcomes: Include 1', 'Adults'],
    ['one below it', 'Population: Include 3', 'Population: Include 2', 'Elderly'],
  ])('keeps the cursor in its own criterion when a drop renumbers the rows: %s', async (_name, before, after, text) => {
    mount();
    box(before).focus();
    box(before).setSelectionRange(2, 4);
    drop(POP, 0, 'outcomes');
    await settle();
    expect(box(after)).toHaveFocus();
    expect(box(after)).toHaveValue(text);
    expect([box(after).selectionStart, box(after).selectionEnd]).toEqual([2, 4]);
  });

  it('keeps the cursor in its own criterion when a drop enters above it', async () => {
    mount({[OUT]: ['Stroke', 'AUROC']});
    drop(OUT, 0, 'population');
    await settle();
    box('Outcomes: Include 1').focus();
    box('Outcomes: Include 1').setSelectionRange(1, 1);
    // It returns to its stored place, above the cursor's criterion.
    drop(POP, 0, 'outcomes');
    await settle();
    expect(box('Outcomes: Include 2')).toHaveFocus();
    expect(box('Outcomes: Include 2')).toHaveValue('AUROC');
    expect(box('Outcomes: Include 2').selectionStart).toBe(1);
  });

  it('says so and moves nothing when the column already has the text', () => {
    const {edits} = mount({[POP]: ['Stroke'], [OUT]: ['Stroke']});
    drop(POP, 0, 'outcomes');
    expect(toast.info).toHaveBeenCalledWith('“Stroke” is already in Outcomes: Include. Nothing was moved.');
    expect(edits()).toEqual({});
  });

  it('does not move the focus on a press on the grip, and still drags after 6px', async () => {
    mount();
    box('Population: Include 3').focus();
    const [grip] = grips();
    expect(press(grip)).toBe(false);
    expect(box('Population: Include 3')).toHaveFocus();
    await pull(5);
    expect(grip).not.toHaveAttribute('data-dragging');
    await pull(12);
    expect(grip).toHaveAttribute('data-dragging');
    // What is carried: the text, under the word of its side.
    expect(document.querySelector('[data-drag-card]')).toHaveTextContent(/^Include\s*Adults$/);
    await escape();
    expect(grip).not.toHaveAttribute('data-dragging');
    expect(document.querySelector('[data-drag-card]')).toBeNull();
  });

  it('commits an open add row when a drag starts', async () => {
    const {edits} = mount({[POP]: ['Adults']});
    await userEvent.click(screen.getByRole('button', {name: 'Add exclude criterion for Population'}));
    await userEvent.keyboard('Children');
    press(grips()[0]);
    expect(screen.getByRole('textbox', {name: 'Population: Exclude'})).toHaveFocus();
    await pull(12);
    expect(screen.queryByRole('textbox', {name: 'Population: Exclude'})).toBeNull();
    expect(box('Population: Exclude 1')).toHaveValue('Children');
    expect(edits()['picots.population.exclusion']).toEqual(['Children']);
    await escape();
  });

  it('lets dnd-kit announce nothing of its own', () => {
    mount();
    const {accessibility} = dnd.props as DndContextProps;
    const said = Object.values(accessibility?.announcements ?? {}).map((announce) => (announce as () => unknown)());
    expect(said).toEqual([undefined, undefined, undefined, undefined]);
    expect(document.body.textContent).not.toMatch(/draggable/i);
  });
});
