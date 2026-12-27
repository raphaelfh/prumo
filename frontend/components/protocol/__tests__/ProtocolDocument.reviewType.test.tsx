/**
 * The document by review type: which elements wait behind "More details", and where the focus stays
 * when that changes. Over the real hook and the fake server.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {type ReactNode} from 'react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {removeButtonId} from '@/components/protocol/CriteriaField';
import {ProtocolDocument} from '@/components/protocol/ProtocolDocument';
import {useGoToField, useGoToFirstError} from '@/hooks/protocol/useGoToField';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {fieldId, type ProtocolFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, framesOf, previousRead, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';
import {type ReviewType} from '@/types/project';

const LABELS = {
  population: 'Population',
  index_models: 'Index models',
  comparator_models: 'Comparators',
  outcomes: 'Outcomes',
  timing: 'Timing',
  setting_and_intended_use: 'Setting',
};

function mount(values: Parameters<typeof protocolReadWith>[0] = {}, over: Partial<ProtocolRead> = {}, extra?: (doc: ProtocolDocumentApi) => ReactNode) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers);
  const read = protocolReadWith(values, {labels: LABELS, ...over});
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const probe: {doc: ProtocolDocumentApi | null} = {doc: null};
  function Harness() {
    'use no memo'; // kept: the harness hands the test what it renders with
    const doc = useProtocolDocument('p1', read);
    probe.doc = doc;
    return extra ? extra(doc) : <ProtocolDocument doc={doc} />;
  }
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {probe, fake, queryClient};
}

const region = (name: string) => screen.getByRole('region', {name});
const byId = (key: ProtocolFieldKey) => document.getElementById(fieldId(key)) as HTMLElement;

describe('ProtocolDocument: the elements follow the review type', () => {
  const SCOPING = {review_type: 'scoping'} as const;
  const scoping = framesOf('scoping', LABELS);
  const eligibility = () => within(region('Eligibility'));
  const more = () => eligibility().getByRole('button', {name: /^More details/});
  /** The part of the section behind "More details": where Radix says the trigger's content is. */
  const behind = () => document.getElementById(more().getAttribute('aria-controls') as string) as HTMLElement;
  const description = (slot: string) => byId(`picots.${slot}.description` as ProtocolFieldKey);
  const WAITING = ['comparator_models', 'outcomes', 'timing'] as const;

  /** Somebody else saved: the page's background read brings it. */
  async function otherSaves(context: ReturnType<typeof mount>, values: Record<string, string>, type: string) {
    context.fake.externalWrite(values);
    act(() => void context.queryClient.setQueryData(protocolKeys.document('p1'), {...context.fake.read(), ...framesOf(type, LABELS)}));
    // The query tells its readers on a later tick.
    await screen.findByLabelText(framesOf(type, LABELS).labels.index_models);
  }

  it('a scoping review shows Population, Concept, Context; the other three wait under More details', async () => {
    mount(SCOPING, scoping);
    for (const label of ['Population', 'Concept', 'Context']) expect(screen.getByLabelText(label)).toBeInTheDocument();
    for (const slot of WAITING) expect(description(slot)).toBeNull();
    await userEvent.click(more());
    for (const slot of WAITING) expect(behind()).toContainElement(description(slot));
    // They come first, before the rare fields.
    const blocks = [...behind().querySelectorAll('textarea')].map((box) => box.id);
    expect(blocks[0]).toBe(fieldId('picots.comparator_models.description'));
    expect(blocks[2]).toBe(fieldId('picots.timing.description'));
  });

  it('an outcome written before stays in the page, as a whole element', async () => {
    mount({...SCOPING, 'picots.outcomes.exclusion': ['Cost']}, scoping);
    expect(description('outcomes')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Cost')).toBeInTheDocument();
    expect(description('timing')).toBeNull();
    await userEvent.click(more());
    expect(behind()).not.toContainElement(description('outcomes'));
  });

  it('More details counts an element once', async () => {
    mount(SCOPING, scoping);
    await userEvent.click(more());
    await userEvent.type(description('outcomes'), 'Any');
    await userEvent.click(eligibility().getAllByRole('button', {name: 'Add include criterion for Outcomes'})[0]);
    await userEvent.keyboard('Death{Enter}');
    expect(more()).toHaveAccessibleName('More details (1 filled)');
  });

  it('saving the type moves the empty elements and keeps what is typed in them', async () => {
    const {probe, fake} = mount({review_type: 'other'});
    const doc = () => probe.doc as ProtocolDocumentApi;
    act(() => doc().form.setValue('review_type', 'scoping'));
    // Typed while the save is on its way: not stored yet, so the element is empty for the new read.
    fake.duringSave(() => doc().form.setValue('picots.comparator_models.description', 'Placebo'));
    await act(async () => void (await doc().save('')));
    fake.duringSave(null);
    // What was typed holds something: it is never tucked away.
    expect(description('comparator_models')).toHaveValue('Placebo');
    for (const slot of ['outcomes', 'timing']) expect(description(slot)).toBeNull();
    expect(more()).toHaveAccessibleName('More details');
    await act(async () => void (await doc().save('')));
    expect(fake.stored('picots.comparator_models.description')).toBe('Placebo');
  });

  it('typing in a waiting element does not move it, nor does a save', async () => {
    const {probe} = mount(SCOPING, scoping);
    await userEvent.click(more());
    const outcomes = description('outcomes');
    await userEvent.type(outcomes, 'Any');
    await act(async () => void (await probe.doc?.save('')));
    expect(description('outcomes')).toBe(outcomes);
    expect(behind()).toContainElement(outcomes);
  });

  it.each(WAITING)('an empty %s with the focus stays when somebody else saves Scoping', async (slot) => {
    const context = mount({review_type: 'other'});
    const box = description(slot);
    await userEvent.click(box);
    await otherSaves(context, SCOPING, 'scoping');
    expect(screen.getByLabelText('Concept')).toBeInTheDocument();
    expect(description(slot)).toBe(box);
    expect(box).toHaveFocus();
    await userEvent.click(more());
    expect(behind()).not.toContainElement(box);
    for (const other of WAITING.filter((name) => name !== slot)) expect(behind()).toContainElement(description(other));
    // Leaving it moves nothing.
    act(() => (document.activeElement as HTMLElement).blur());
    expect(description(slot)).toBe(box);
    expect(behind()).not.toContainElement(box);
  });

  it('an element that had the focus and lost it moves with the others', async () => {
    const context = mount({review_type: 'other'});
    await userEvent.click(description('outcomes'));
    await userEvent.click(byId('review_title'));
    await otherSaves(context, SCOPING, 'scoping');
    // The stale hold is corrected in a second render.
    await waitFor(() => expect(description('outcomes')).toBeNull());
  });

  it('the way back: an element open behind More details keeps the focus when the type stops being scoping', async () => {
    const context = mount(SCOPING, scoping);
    await userEvent.click(more());
    const box = description('outcomes');
    await userEvent.click(box);
    await otherSaves(context, {review_type: 'interventional'}, 'interventional');
    expect(description('outcomes')).toBe(box);
    expect(box).toHaveFocus();
    expect(behind()).toContainElement(box);
    for (const other of ['comparator_models', 'timing']) {
      expect(description(other)).toBeInTheDocument();
      expect(behind()).not.toContainElement(description(other));
    }
  });

  it('goes to a clash in a waiting element: More details opens, the field has the focus', async () => {
    // Clashes and errors go to their field this way (useGoToField).
    function Go({doc}: {doc: ProtocolDocumentApi}) {
      const go = useGoToField(doc);
      return (
        <>
          <ProtocolDocument doc={doc} />
          <button type="button" onClick={() => go('picots.outcomes.description')}>
            go
          </button>
        </>
      );
    }
    mount(SCOPING, scoping, (doc) => <Go doc={doc} />);
    await userEvent.click(screen.getByRole('button', {name: 'go'}));
    await waitFor(() => expect(description('outcomes')).toHaveFocus());
    expect(behind()).toContainElement(description('outcomes'));
  });

  const removeX = () => document.getElementById(removeButtonId('picots.comparator_models.inclusion', 0)) as HTMLElement;
  const saveAs = async (context: ReturnType<typeof mount>, type: ReviewType) => {
    act(() => context.probe.doc?.form.setValue('review_type', type));
    await act(async () => void (await context.probe.doc?.save('')));
  };

  it('a focused X that removes its row leaves no hold: the empty element moves', async () => {
    const context = mount({review_type: 'other', 'picots.comparator_models.inclusion': ['Placebo']});
    await userEvent.click(removeX());
    await saveAs(context, 'scoping');
    expect(screen.getByLabelText('Concept')).toBeInTheDocument();
    expect(description('comparator_models')).toBeNull();
  });

  it('the way back: a removed row leaves no hold behind More details either', async () => {
    const context = mount(SCOPING, scoping);
    await userEvent.click(more());
    await userEvent.click(eligibility().getByRole('button', {name: 'Add include criterion for Comparators'}));
    await userEvent.keyboard('Placebo{Enter}');
    await userEvent.click(removeX());
    await saveAs(context, 'interventional');
    expect(screen.queryByLabelText('Concept')).toBeNull();
    expect(description('comparator_models')).toBeInTheDocument();
    expect(behind()).not.toContainElement(description('comparator_models'));
  });

  it('a window that loses the focus keeps the hold', async () => {
    const context = mount({review_type: 'other'});
    const box = description('outcomes');
    await userEvent.click(box);
    // The window blurs: the control stays the document's active element.
    fireEvent.focusOut(box);
    await otherSaves(context, SCOPING, 'scoping');
    expect(description('outcomes')).toBe(box);
    fireEvent.focusIn(box);
    expect(box).toHaveFocus();
  });

  it('Add moves the focus inside the block and keeps the hold', async () => {
    const context = mount({review_type: 'other'});
    act(() => eligibility().getByRole('button', {name: 'Add include criterion for Outcomes'}).focus());
    await userEvent.keyboard('{Enter}');
    const row = document.activeElement as HTMLElement;
    expect(row).toHaveAttribute('data-add-row');
    await otherSaves(context, SCOPING, 'scoping');
    expect(row).toHaveFocus();
    expect(row).toBeInTheDocument();
  });

  it('unsaved text is never tucked away when the list changes, and the next save sends it', async () => {
    const context = mount({review_type: 'other'});
    const box = description('comparator_models');
    await userEvent.type(box, 'Placebo');
    await userEvent.click(byId('review_title'));
    context.fake.externalWrite(SCOPING);
    await act(async () => void (await context.probe.doc?.loadLatest()));
    expect(screen.getByLabelText('Concept')).toBeInTheDocument();
    expect(description('comparator_models')).toBe(box);
    expect(box).toHaveValue('Placebo');
    expect(description('outcomes')).toBeNull();
    await act(async () => void (await context.probe.doc?.save('')));
    expect(context.fake.stored('picots.comparator_models.description')).toBe('Placebo');
  });

  it('the rare context field is "Context and setting", for every type', async () => {
    for (const type of ['interventional', 'scoping'] as const) {
      mount({review_type: type}, framesOf(type, LABELS));
      await userEvent.click(more());
      expect(screen.getByLabelText('Context and setting')).toBe(byId('review_context'));
      cleanup();
    }
  });

  it('an AI draft that arrives in a tucked element is counted and marked', async () => {
    const context = mount(SCOPING, scoping);
    context.fake.externalWrite({'picots.outcomes.description': 'Falls'});
    act(() => void context.queryClient.setQueryData(protocolKeys.document('p1'), {...context.fake.read(), ...scoping, ai_fields: ['picots.outcomes.description']}));
    const filled = await eligibility().findByRole('button', {name: 'More details (1 filled)'});
    await userEvent.click(filled);
    expect(behind()).toContainElement(description('outcomes'));
    expect(description('outcomes')).toHaveAccessibleDescription(/AI draft/);
  });

  it('an error in a tucked element is counted and reached', async () => {
    function Go({doc}: {doc: ProtocolDocumentApi}) {
      const go = useGoToFirstError(doc);
      return (
        <>
          <ProtocolDocument doc={doc} />
          <button type="button" onClick={() => go()}>
            go
          </button>
        </>
      );
    }
    const {probe} = mount(SCOPING, scoping, (doc) => <Go doc={doc} />);
    act(() => {
      probe.doc?.form.setValue('picots.outcomes.description', 'Falls');
      probe.doc?.form.setError('picots.outcomes.description', {type: 'server', message: 'Not accepted'});
    });
    expect(more()).toHaveAccessibleName('More details (1 filled)');
    await userEvent.click(screen.getByRole('button', {name: 'go'}));
    await waitFor(() => expect(description('outcomes')).toHaveFocus());
    expect(behind()).toContainElement(description('outcomes'));
    expect(description('outcomes')).toHaveAccessibleDescription(/Not accepted/);
  });

  it('a diagnostic review asks for the Target condition; the others for the Condition', () => {
    mount({review_type: 'diagnostic'}, framesOf('diagnostic', LABELS));
    expect(screen.getByLabelText('Target condition')).toBe(byId('condition_studied'));
    expect(screen.queryByLabelText('Condition')).toBeNull();
    cleanup();
    mount({review_type: 'scoping'}, scoping);
    expect(screen.getByLabelText('Condition')).toBe(byId('condition_studied'));
  });

  it('no more_slots: as today', () => {
    mount({review_type: 'other'}, {...previousRead({labels: LABELS}), needs: [], unknown: 1} as never);
    for (const slot of WAITING) expect(description(slot)).toBeInTheDocument();
  });
});
