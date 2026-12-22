/**
 * The document over the real hook and a fake server that merges by the server's own rule. The page
 * (Task 7) does not exist yet: `Harness` stands in for it, mounting what the page will mount.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {Profiler, type ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {AiContextPreview} from '@/components/protocol/AiContextPreview';
import {ProtocolDocument} from '@/components/protocol/ProtocolDocument';
import {ProtocolSection} from '@/components/protocol/ProtocolSection';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {
  editsOf,
  fieldId,
  PROTOCOL_FIELDS,
  type ProtocolFieldKey,
  type ProtocolRead,
} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, protocolReadWith, sampleValue} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const ALL_KEYS = Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[];
const LABELS = {
  population: 'Population',
  index_models: 'Index models',
  comparator_models: 'Comparators',
  outcomes: 'Outcomes',
  timing: 'Timing',
  setting_and_intended_use: 'Setting',
};

interface Probe {
  doc: ProtocolDocumentApi | null;
  pageRenders: number;
}

function mount(values: Parameters<typeof protocolReadWith>[0] = {}, over: Partial<ProtocolRead> = {}, extra?: (doc: ProtocolDocumentApi) => ReactNode) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers);
  const read = protocolReadWith(values, {labels: LABELS, ...over});
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const probe: Probe = {doc: null, pageRenders: 0};
  function Harness() {
    'use no memo'; // kept: the harness counts its own renders, which the compiler would skip
    const doc = useProtocolDocument('p1', read);
    probe.doc = doc;
    probe.pageRenders += 1;
    return extra ? extra(doc) : <ProtocolDocument doc={doc} />;
  }
  render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
  const edits = () => editsOf((probe.doc as ProtocolDocumentApi).form.getValues(), read);
  return {probe, read, edits};
}

const region = (name: string) => screen.getByRole('region', {name});
const byId = (key: ProtocolFieldKey) => document.getElementById(fieldId(key)) as HTMLElement;

describe('ProtocolDocument', () => {
  it.each(ALL_KEYS)('%s shows its stored value and takes an edit', async (key) => {
    const values = Object.fromEntries(ALL_KEYS.map((k) => [k, sampleValue(k)]));
    const {edits} = mount(values);
    const control = PROTOCOL_FIELDS[key].control;
    const value = sampleValue(key);
    const el = byId(key);
    expect(el, 'the field has its place on the page').toBeTruthy();

    if (control === 'tags') {
      for (const item of value as string[]) expect(screen.getByText(item)).toBeInTheDocument();
      await userEvent.type(el, 'added{Enter}');
    } else if (control === 'criteria') {
      for (const item of value as string[]) expect(screen.getByDisplayValue(item)).toBeInTheDocument();
      await userEvent.type(el, 'added{Enter}');
    } else if (control === 'switch') {
      expect(el).toHaveAttribute('aria-checked', String(value));
      await userEvent.click(el);
    } else if (control === 'reviewType' || control === 'status') {
      expect(el).toHaveTextContent(control === 'reviewType' ? 'Diagnostic Tests' : 'Ongoing');
      await userEvent.click(el);
      await userEvent.click(await screen.findByRole('option', {name: control === 'reviewType' ? 'Interventions' : 'Discontinued'}));
    } else if (control === 'stage') {
      expect(el).toHaveTextContent('Completed');
      await userEvent.click(el);
      await userEvent.click(await screen.findByRole('option', {name: 'Started'}));
    } else {
      expect(el).toHaveValue(value as string);
      fireEvent.change(el, {target: {value: control === 'date' ? '2024-02-02' : 'edited'}});
    }
    expect(Object.keys(edits())).toContain(key);
  });

  it('an empty field asks its question and has a real label', () => {
    mount();
    const population = screen.getByLabelText('Population');
    expect(population).toHaveAttribute('placeholder', 'Who is studied?');
    expect(screen.getByLabelText('Population: Include')).toHaveAttribute('placeholder', 'Include studies that…');
    expect(screen.getByLabelText('Review question')).toHaveAttribute('placeholder', 'What do you want to find out?');
    expect(screen.getByLabelText('Funding')).toBeInTheDocument();
  });

  it('rare fields wait behind More details only while empty', async () => {
    mount();
    const registration = within(region('Registration'));
    expect(registration.getByLabelText('Funding')).toBeInTheDocument();
    expect(registration.queryByLabelText('Publication plans')).toBeNull();
    await userEvent.click(registration.getByRole('button', {name: 'More details'}));
    expect(registration.getByLabelText('Publication plans')).toBeInTheDocument();
  });

  it('a rare field that is filled sits in the page at once', () => {
    mount({'protocol_metadata.publication_plans': 'A journal'});
    expect(within(region('Registration')).getByLabelText('Publication plans')).toHaveValue('A journal');
  });

  it('a stored free-text date is shown as text, a real date as a date', () => {
    mount({'protocol_metadata.search_date_from': 'January 2015', 'protocol_metadata.search_date_to': '2026-01-05'});
    const from = screen.getByLabelText('Search from');
    expect(from).toHaveValue('January 2015');
    expect(from).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Search to')).toHaveAttribute('type', 'date');
    fireEvent.change(from, {target: {value: 'February 2015'}});
    expect(from).toHaveValue('February 2015');
  });

  it('an unknown stored status is still shown', () => {
    mount({'protocol_metadata.review_status': 'paused by the team'});
    expect(screen.getByRole('combobox', {name: 'Status'})).toHaveTextContent('paused by the team');
  });

  it('criteria are added, edited in place and removed; an emptied one goes on blur', async () => {
    const {edits} = mount({'picots.population.inclusion': ['Adults', 'Children']});
    const add = screen.getByLabelText('Population: Include');
    await userEvent.type(add, 'Elderly{Enter}');
    expect(screen.getByDisplayValue('Elderly')).toBeInTheDocument();
    expect(add).toHaveValue('');
    expect(edits()['picots.population.inclusion']).toEqual(['Adults', 'Children', 'Elderly']);

    const adults = screen.getByDisplayValue('Adults');
    await userEvent.clear(adults);
    await userEvent.type(adults, 'Young adults');
    expect(edits()['picots.population.inclusion']).toEqual(['Young adults', 'Children', 'Elderly']);

    await userEvent.clear(screen.getByDisplayValue('Children'));
    await userEvent.tab();
    expect(edits()['picots.population.inclusion']).toEqual(['Young adults', 'Elderly']);

    await userEvent.click(screen.getByRole('button', {name: 'Remove item 2 from Population: Include'}));
    expect(edits()['picots.population.inclusion']).toEqual(['Young adults']);
  });

  it('a criterion half typed is added when the field is left', async () => {
    const {edits} = mount();
    await userEvent.type(screen.getByLabelText('Population: Exclude'), 'Pregnant');
    await userEvent.tab();
    expect(edits()['picots.population.exclusion']).toEqual(['Pregnant']);
  });

  it('the title keeps no line break', async () => {
    mount();
    const title = screen.getByLabelText('Title');
    await userEvent.click(title);
    await userEvent.paste('A\nB');
    expect(title).toHaveValue('A B');
  });

  it('the outline says Done or how many are left, and follows unsaved edits', () => {
    mount({
      review_title: 'T',
      'protocol_metadata.review_question': 'Q',
      condition_studied: 'C',
      review_rationale: 'R',
      review_keywords: ['a', 'b', 'c'],
    });
    const rail = screen.getByRole('navigation', {name: 'Protocol outline'});
    expect(within(rail).getByRole('button', {name: /Research question/})).toHaveTextContent('Done');
    expect(within(rail).getByRole('button', {name: /Methods/})).toHaveTextContent('4 left');
    fireEvent.change(screen.getByLabelText('Study selection'), {target: {value: 'Two reviewers'}});
    expect(within(rail).getByRole('button', {name: /Methods/})).toHaveTextContent('3 left');
    fireEvent.change(screen.getByLabelText('Title'), {target: {value: ''}});
    expect(within(rail).getByRole('button', {name: /Research question/})).toHaveTextContent('1 left');
  });

  it('an outline item scrolls to its heading and focuses it', async () => {
    mount();
    const spy = vi.spyOn(Element.prototype, 'scrollIntoView');
    await userEvent.click(within(screen.getByRole('navigation', {name: 'Protocol outline'})).getByRole('button', {name: /Methods/}));
    expect(spy.mock.contexts).toContain(region('Methods'));
    expect(region('Methods')).toHaveFocus();
    spy.mockRestore();
  });

  it('a field written by an AI is marked until it is edited', () => {
    mount({review_title: 'Drafted'}, {ai_fields: ['review_title']});
    const title = screen.getByLabelText('Title');
    expect(title).toHaveAccessibleDescription(/AI draft/);
    fireEvent.change(title, {target: {value: 'Mine'}});
    expect(title).not.toHaveAccessibleDescription(/AI draft/);
  });

  it('a field past its limit says so once left, linked to the control', async () => {
    const {edits} = mount();
    const question = screen.getByLabelText('Review question');
    fireEvent.change(question, {target: {value: 'x'.repeat(4001)}});
    expect(question).not.toHaveAttribute('aria-invalid', 'true');
    await userEvent.click(question);
    await userEvent.tab();
    expect(question).toHaveAttribute('aria-invalid', 'true');
    expect(question).toHaveAccessibleDescription('At most 4000 characters');
    expect(edits()['protocol_metadata.review_question']).toHaveLength(4001);
  });

  it('a stored value past its limit says nothing until it is edited', async () => {
    mount({'protocol_metadata.review_question': 'x'.repeat(4001)});
    const question = screen.getByLabelText('Review question');
    await userEvent.click(question);
    await userEvent.tab();
    fireEvent.change(screen.getByLabelText('Condition'), {target: {value: 'Asthma'}});
    await userEvent.tab();
    expect(question).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('a member who is not a manager reads every field and changes none', () => {
    mount({review_keywords: ['kw'], 'picots.population.inclusion': ['Adults'], review_type: 'diagnostic'}, {can_edit: false});
    expect(screen.getByLabelText('Title')).toHaveAttribute('readonly');
    expect(screen.getByLabelText('Review question')).toHaveAttribute('readonly');
    expect(screen.getByDisplayValue('Adults')).toHaveAttribute('readonly');
    expect(screen.getByText('kw')).toBeInTheDocument();
    for (const select of screen.getAllByRole('combobox')) expect(select).toBeDisabled();
    for (const toggle of screen.getAllByRole('switch')) expect(toggle).toBeDisabled();
    expect(screen.queryByRole('button', {name: /^(Remove|Add)/})).toBeNull();
    expect(screen.queryByLabelText('Population: Include')).toBeNull();
  });

  it('typing renders only the field typed in', async () => {
    const onRender = vi.fn();
    const {probe} = mount({}, {}, (doc) => (
      <>
        <ProtocolSection doc={doc} section="question" registerSection={() => undefined} />
        <Profiler id="methods" onRender={onRender}>
          <ProtocolSection doc={doc} section="methods" registerSection={() => undefined} />
        </Profiler>
      </>
    ));
    onRender.mockClear();
    const renders = probe.pageRenders;
    await userEvent.type(screen.getByLabelText('Title'), 'twenty characters!!!');
    expect(screen.getByLabelText('Title')).toHaveValue('twenty characters!!!');
    expect(onRender).not.toHaveBeenCalled();
    expect(probe.pageRenders).toBe(renders);
  });

  it('goes to a field and focuses it', () => {
    function Go({doc}: {doc: ProtocolDocumentApi}) {
      const go = useGoToField();
      return (
        <>
          <ProtocolDocument doc={doc} />
          <button type="button" onClick={() => go('protocol_metadata.funding')}>
            go
          </button>
        </>
      );
    }
    mount({}, {}, (doc) => <Go doc={doc} />);
    act(() => screen.getByRole('button', {name: 'go'}).click());
    expect(screen.getByLabelText('Funding')).toHaveFocus();
  });
});

describe('AiContextPreview', () => {
  it('shows the AI text as last saved, and warns at the limit', () => {
    render(<AiContextPreview preview={'x'.repeat(4000)} />);
    expect(screen.getByText('What the AI is sent, as last saved')).toBeInTheDocument();
    expect(screen.getByText('4,000 / 4,000')).toBeInTheDocument();
    expect(screen.getByText('Only the first 4,000 characters reach the AI.')).toBeInTheDocument();
  });

  it('says so when there is nothing yet', () => {
    render(<AiContextPreview preview={null} />);
    expect(screen.getByText('Nothing yet.')).toBeInTheDocument();
  });

  it('is quiet below the limit', () => {
    render(<AiContextPreview preview="short" />);
    expect(screen.getByText('5 / 4,000')).toBeInTheDocument();
    expect(screen.queryByText(/Only the first/)).toBeNull();
  });
});
