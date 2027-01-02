/**
 * What a person wrote in the form survives a failed read, a refused save, a
 * deleted question and a change of account. The real store and a real query
 * cache run here; only the network is a stand-in.
 */
import {act, render, renderHook, screen, waitFor} from '@testing-library/react';
import {QueryClientProvider} from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const order = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {from: () => ({select: () => ({eq: () => ({order})})})},
}));
vi.mock('@/services/extractionFieldService', () => ({
  insertField: vi.fn(),
  updateField: vi.fn(),
  deleteField: vi.fn(async () => ({ok: true, data: undefined})),
}));
vi.mock('@/services/templateService', async (original) => ({
  ...(await original<object>()),
  updateSection: vi.fn(),
}));
vi.mock('sonner', () => ({toast: {error: vi.fn(), success: vi.fn()}}));

import {toast} from 'sonner';

import {useCommitText} from '@/components/extraction/template-config/useCommitText';
import {usePendingInserts} from '@/components/extraction/template-config/usePendingInserts';
import {useDeleteTemplateField} from '@/hooks/extraction/useDeleteTemplateField';
import {useFieldSaves} from '@/hooks/extraction/useFieldSaves';
import {resetTemplateFieldInsertQueueForTests} from '@/hooks/extraction/useInsertTemplateField';
import {useTemplateEntityTypes} from '@/hooks/extraction/useTemplateEntityTypes';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {insertField, updateField} from '@/services/extractionFieldService';
import {updateSection} from '@/services/templateService';
import {
  clearAllTemplateSaves,
  fieldSaves,
  forgetSavesOf,
  trackTemplateWrite,
  useTemplateSaving,
  withFieldSaves,
} from '@/stores/templateSaves';
import type {ExtractionField} from '@/types/extraction';

const AGE = {rowId: 'f1', label: 'Age'};
const REFUSED = {ok: false, error: new Error('The server did not answer.')} as const;
const choices = (...values: string[]) => values.map((value) => ({value, label: value}));

/** What the server holds. */
let section: {label: string; fields: Partial<ExtractionField>[]};
const readFails = () => order.mockResolvedValueOnce({data: null, error: new Error('Failed to fetch')});

function mount() {
  const client = new AppQueryClient({
    defaultOptions: {...queryDefaultOptions, queries: {...queryDefaultOptions.queries, retry: false}},
  });
  return renderHook(
    () => {
      const {saves, save, saveSection, retry} = useFieldSaves('p1', 't1');
      const {entityTypes} = useTemplateEntityTypes('t1');
      const pending = usePendingInserts({projectId: 'p1', templateId: 't1', entityTypes, onDrained: () => {}});
      return {
        saves,
        save,
        saveSection,
        retry,
        pending,
        label: entityTypes[0]?.label,
        remove: useDeleteTemplateField('p1', 't1'),
        saving: useTemplateSaving('t1'),
        shown: withFieldSaves(
          pending.withPending(entityTypes.flatMap((et) => et.fields) as never),
          saves,
        ) as unknown as ExtractionField[],
      };
    },
    {
      wrapper: ({children}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    },
  );
}

async function mounted() {
  const hook = mount();
  await waitFor(() => expect(hook.result.current.shown).toHaveLength(1));
  return hook;
}

beforeEach(() => {
  vi.clearAllMocks();
  clearAllTemplateSaves();
  resetTemplateFieldInsertQueueForTests();
  section = {label: 'People', fields: [{id: 'f1', label: 'Age', sort_order: 1, allowed_values: choices('A')}]};
  order.mockImplementation(async () => ({
    data: [{id: 's1', name: 's1', sort_order: 1, label: section.label, fields: structuredClone(section.fields)}],
    error: null,
  }));
  vi.mocked(updateField).mockImplementation(async (_p, _t, id, updates) => {
    const held = section.fields.find((field) => field.id === id);
    return {ok: true, data: Object.assign(held ?? {}, updates) as ExtractionField};
  });
  vi.mocked(insertField).mockImplementation(async (_p, _t, field) => {
    const row = {...field, id: `new-${section.fields.length}`} as ExtractionField;
    section.fields.push(row);
    return {ok: true, data: row};
  });
});

describe('a read that fails after the save', () => {
  it('an option that was saved stays, and the next one is added to it', async () => {
    const {result} = await mounted();
    const add = (value: string) =>
      act(async () => {
        const options = result.current.shown[0].allowed_values ?? [];
        await result.current.save([{...AGE, updates: {allowed_values: [...options, ...choices(value)]}}]);
      });
    readFails();
    await add('B');
    await waitFor(() => expect(result.current.saves).toEqual([]));
    expect(result.current.shown[0].allowed_values).toEqual(choices('A', 'B'));
    await add('C');
    expect(section.fields[0].allowed_values).toEqual(choices('A', 'B', 'C'));
  });

  it('a new question stays, with what was written in it meanwhile', async () => {
    const {result} = await mounted();
    readFails();
    act(() => result.current.pending.insertField('s1', 'Weight'));
    act(() => result.current.pending.updatePending([...result.current.pending.pendingRowIds][0], {description: 'In kg'}));
    await waitFor(() => expect(result.current.pending.pendingRowIds.size).toBe(0));
    expect(result.current.shown[1]).toMatchObject({id: 'new-1', label: 'Weight', description: 'In kg'});
  });

  it('a deleted question does not come back', async () => {
    const {result} = await mounted();
    readFails();
    await act(() => result.current.remove.mutateAsync({fieldId: 'f1'}));
    await waitFor(() => expect(result.current.shown).toEqual([]));
  });

  it('a setting of a section shows as it was saved', async () => {
    vi.mocked(updateSection).mockResolvedValue({ok: true, data: {label: 'Participants'} as never});
    const {result} = await mounted();
    readFails();
    await act(() => result.current.saveSection({rowId: 's1', label: 'People'}, {label: 'Participants'}));
    await waitFor(() => expect(result.current.label).toBe('Participants'));
  });
});

describe('a refused edit with a newer one behind it', () => {
  it('the newer text shows, and nothing offers to write the old one again', async () => {
    const {result} = await mounted();
    vi.mocked(updateField).mockResolvedValueOnce(REFUSED);
    await act(async () => {
      await Promise.all([result.current.save([{...AGE, updates: {label: 'Old'}}]), result.current.save([{...AGE, updates: {label: 'New'}}])]);
    });
    await waitFor(() => expect(result.current.saves).toEqual([]));
    expect(result.current.shown[0].label).toBe('New');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('what the newer one leaves alone is still kept, and said', async () => {
    const {result} = await mounted();
    vi.mocked(updateField).mockResolvedValueOnce(REFUSED);
    await act(async () => {
      await Promise.all([
        result.current.save([{...AGE, updates: {label: 'Old', description: 'In years'}}]),
        result.current.save([{...AGE, updates: {label: 'New'}}]),
      ]);
    });
    await waitFor(() => expect(result.current.saves).toHaveLength(1));
    expect(result.current.saves[0]).toMatchObject({status: 'failed', updates: {description: 'In years'}});
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it('the same for a question that is still on its way', async () => {
    const {result} = await mounted();
    vi.mocked(updateField).mockResolvedValueOnce(REFUSED);
    act(() => result.current.pending.insertField('s1', 'Weight'));
    const key = [...result.current.pending.pendingRowIds][0];
    act(() => result.current.pending.updatePending(key, {description: 'Old'}));
    act(() => result.current.pending.updatePending(key, {description: 'New'}));
    await waitFor(() => expect(result.current.pending.pendingRowIds.size).toBe(0));
    expect(result.current.saves).toEqual([]);
    expect(result.current.shown[1].description).toBe('New');
  });
});

it('deleting a question takes its refused edit with it', async () => {
  const {result} = await mounted();
  vi.mocked(updateField).mockResolvedValueOnce(REFUSED);
  await act(async () => void (await result.current.save([{...AGE, updates: {label: 'Old'}}])));
  expect(result.current.saves).toHaveLength(1);
  await act(() => result.current.remove.mutateAsync({fieldId: 'f1'}));
  expect(result.current.saves).toEqual([]);
});

it('deleting a section takes what waits in it with it, and nothing else', async () => {
  vi.mocked(updateSection).mockResolvedValue(REFUSED);
  const {result} = await mounted();
  vi.mocked(updateField).mockResolvedValueOnce(REFUSED);
  await act(async () => {
    await result.current.save([{...AGE, updates: {label: 'Old'}}]);
    await result.current.saveSection({rowId: 's1', label: 'People'}, {label: 'Participants'});
  });
  act(() => forgetSavesOf('t1', new Set(['s1'])));
  expect(result.current.saves).toEqual([expect.objectContaining({rowId: 'f1'})]);
});

describe('another account', () => {
  it('text half typed is neither sent nor kept for the next person', async () => {
    function Pane() {
      const {save} = useFieldSaves('p1', 't1');
      const control = useCommitText('Age', (label) => void save([{...AGE, updates: {label}}]));
      return <input aria-label="Question" {...control} />;
    }
    const {unmount} = render(
      <QueryClientProvider client={new AppQueryClient()}>
        <Pane />
      </QueryClientProvider>,
    );
    await userEvent.type(screen.getByLabelText('Question'), ' at entry');
    clearAllTemplateSaves(); // adoptIdentity, before React takes the page down
    unmount();
    await act(async () => {});
    expect(fieldSaves('t1')).toEqual([]);
    expect(updateField).not.toHaveBeenCalled();
  });

  it('an edit that waits its turn is not sent, and a refusal that comes late is not kept', async () => {
    const {result} = await mounted();
    let refuse!: () => void;
    vi.mocked(updateField).mockReturnValueOnce(new Promise((done) => (refuse = () => done(REFUSED))));
    let ended!: Promise<unknown>;
    act(() => {
      ended = Promise.all([result.current.save([{...AGE, updates: {label: 'One'}}]), result.current.save([{...AGE, updates: {unit: 'y'}}])]);
    });
    await waitFor(() => expect(updateField).toHaveBeenCalledTimes(1));
    act(() => clearAllTemplateSaves());
    await act(async () => {
      refuse();
      await ended;
    });
    expect(updateField).toHaveBeenCalledTimes(1);
    expect(fieldSaves('t1')).toEqual([]);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('a question that waits its turn is not sent either', async () => {
    const {result} = await mounted();
    act(() => result.current.pending.insertField('s1', 'Weight'));
    clearAllTemplateSaves();
    await act(async () => {
      await new Promise((later) => setTimeout(later, 20));
    });
    expect(insertField).not.toHaveBeenCalled();
  });

  it('a write under way at the change does not make the next ones look finished', async () => {
    const {result} = await mounted();
    let end!: () => void;
    const first = trackTemplateWrite('t1', () => new Promise<void>((done) => (end = done)));
    act(() => clearAllTemplateSaves());
    await act(async () => {
      end();
      await first;
    });
    let second!: Promise<void>;
    act(() => {
      second = trackTemplateWrite('t1', () => new Promise<void>((done) => (end = done)));
    });
    expect(result.current.saving).toBe(true);
    await act(async () => {
      end();
      await second;
    });
    expect(result.current.saving).toBe(false);
  });
});
