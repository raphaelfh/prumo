/**
 * The document over the real hook and a fake server that merges by the server's own rule. The page
 * (Task 7) does not exist yet: `Harness` stands in for it, mounting what the page will mount.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, cleanup, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {Profiler, type ReactNode} from 'react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

const outline = vi.hoisted(() => ({renders: 0}));
vi.mock('@/components/settings/SectionLayout', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/components/settings/SectionLayout')>();
  // The outline counts every commit of a status, and of the rail itself.
  const Counting: typeof original.SectionLayout = (props) => (
    <Profiler id="rail" onRender={() => undefined}>
      <original.SectionLayout
        {...props}
        items={props.items.map((item) => ({
          ...item,
          status: (
            <Profiler id={`status-${item.id}`} onRender={() => (outline.renders += 1)}>
              {item.status}
            </Profiler>
          ),
        }))}
      />
    </Profiler>
  );
  return {...original, SectionLayout: Counting};
});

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
import {createProtocolServer, framesOf, previousRead, protocolReadWith, sampleValue} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';
import {REVIEW_TYPES, type ReviewType} from '@/types/project';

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
      <MemoryRouter>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const edits = () => editsOf((probe.doc as ProtocolDocumentApi).form.getValues(), read);
  return {probe, read, edits, fake, queryClient};
}

const TYPE_LINES: Record<ReviewType, string> = {
  interventional: 'Whether a treatment or another action works, and how safe it is.',
  predictive_model: 'How well a model tells what will happen to a person.',
  diagnostic: 'How well a test finds a condition that is there now.',
  prognostic: 'Which factors go together with how people with a condition do later.',
  qualitative: 'What people say about their experiences, views and reasons.',
  scoping: 'A map of what has been studied, before a narrower question.',
  other: 'None of these, or not decided yet.',
};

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
      await userEvent.click(el);
      await userEvent.keyboard('added{Enter}');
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
    expect(screen.queryByLabelText('Population: Include')).toBeNull();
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

  it.each(Object.keys(REVIEW_TYPES) as ReviewType[])('%s: its line is under the field, in the list, and in neither name', async (type) => {
    mount({review_type: type});
    const {label} = REVIEW_TYPES[type];
    const field = byId('review_type');
    expect(field.textContent).toBe(label);
    expect(field).toHaveAccessibleDescription(TYPE_LINES[type]);
    expect(screen.getByText(TYPE_LINES[type])).toBeInTheDocument();
    await userEvent.click(field);
    const option = await screen.findByRole('option', {name: label});
    expect(option).toHaveAccessibleDescription(TYPE_LINES[type]);
    expect(within(option).getByText(TYPE_LINES[type])).toBeInTheDocument();
  });

  it('a type drafted by the AI is described by the mark and by its line', () => {
    mount({review_type: 'diagnostic'}, {ai_fields: ['review_type']});
    const field = byId('review_type');
    expect(field).toHaveAccessibleDescription(`AI draft ${TYPE_LINES.diagnostic}`);
  });

  it('choosing another type changes the line at once', async () => {
    mount({review_type: 'diagnostic'});
    await userEvent.click(byId('review_type'));
    await userEvent.click(await screen.findByRole('option', {name: 'Interventions'}));
    expect(byId('review_type')).toHaveAccessibleDescription(
      `${TYPE_LINES.interventional} The elements and what is left follow the new type once you save.`,
    );
    expect(screen.queryByText(TYPE_LINES.diagnostic)).toBeNull();
  });

  it.each(['', 'a type from elsewhere'])('no line for the stored type "%s"', (stored) => {
    mount({review_type: stored});
    expect(document.getElementById(`${fieldId('review_type')}-hint`)).toBeNull();
    expect(byId('review_type')).not.toHaveAttribute('aria-describedby');
  });

  it('the status field has no line, under it or in its list', async () => {
    mount({'protocol_metadata.review_status': 'ongoing'});
    const status = byId('protocol_metadata.review_status');
    expect(document.getElementById(`${status.id}-hint`)).toBeNull();
    expect(status).not.toHaveAttribute('aria-describedby');
    await userEvent.click(status);
    for (const option of await screen.findAllByRole('option')) expect(option).not.toHaveAttribute('aria-describedby');
  });

  it('a reader sees the line too', () => {
    mount({review_type: 'qualitative'}, {can_edit: false});
    expect(byId('review_type')).toBeDisabled();
    expect(byId('review_type')).toHaveAccessibleDescription(TYPE_LINES.qualitative);
  });

  it('criteria are added, edited in place and removed', async () => {
    const {edits} = mount({'picots.population.inclusion': ['Adults', 'Children']});
    await userEvent.click(screen.getByRole('button', {name: 'Add include criterion for Population'}));
    const add = screen.getByLabelText('Population: Include');
    expect(add).toHaveFocus();
    expect(add).toHaveAttribute('placeholder', 'Include studies that…');
    await userEvent.keyboard('Elderly{Enter}');
    expect(screen.getByDisplayValue('Elderly')).toBeInTheDocument();
    expect(add).toHaveValue('');
    expect(add).toHaveFocus();
    expect(edits()['picots.population.inclusion']).toEqual(['Adults', 'Children', 'Elderly']);

    const adults = screen.getByDisplayValue('Adults');
    await userEvent.clear(adults);
    await userEvent.type(adults, 'Young adults');
    expect(edits()['picots.population.inclusion']).toEqual(['Young adults', 'Children', 'Elderly']);

    await userEvent.click(screen.getByRole('button', {name: 'Remove item 2 from Population: Include'}));
    expect(edits()['picots.population.inclusion']).toEqual(['Young adults', 'Elderly']);
  });

  it('an empty side shows no box, one button per side, side by side', () => {
    mount();
    const population = screen.getAllByRole('button', {name: /^Add (include|exclude) criterion for Population$/});
    expect(population).toHaveLength(2);
    expect(screen.queryByLabelText('Population: Include')).toBeNull();
    expect(screen.queryByLabelText('Population: Exclude')).toBeNull();
    expect(population[0].parentElement).toBe(population[1].parentElement);
  });

  it('a filled criterion says Include or Exclude in words and in its tint', () => {
    mount({'picots.population.inclusion': ['Adults'], 'picots.population.exclusion': ['Children']});
    const adults = screen.getByDisplayValue('Adults');
    const children = screen.getByDisplayValue('Children');
    expect(adults).toHaveClass('bg-success/10', 'border-input');
    expect(children).toHaveClass('bg-destructive/10', 'border-input');
    expect(adults.parentElement?.parentElement).toHaveTextContent('Include');
    expect(children.parentElement?.parentElement).toHaveTextContent('Exclude');
  });

  it('leaving the add row empty closes it; leaving it with text keeps the text', async () => {
    const {edits} = mount();
    await userEvent.click(screen.getByRole('button', {name: 'Add include criterion for Population'}));
    await userEvent.tab();
    expect(screen.queryByLabelText('Population: Include')).toBeNull();
    expect(screen.getByRole('button', {name: 'Add include criterion for Population'})).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', {name: 'Add exclude criterion for Population'}));
    await userEvent.keyboard('Pregnant');
    await userEvent.tab();
    expect(edits()['picots.population.exclusion']).toEqual(['Pregnant']);
    expect(screen.queryByLabelText('Population: Exclude')).toBeNull();
  });

  it('a cleared criterion stays until its own X: a click never acts on another row', async () => {
    const {edits} = mount({'picots.population.inclusion': ['One', 'Two', 'Three']});
    await userEvent.clear(screen.getByDisplayValue('One'));
    await userEvent.click(screen.getByRole('button', {name: 'Remove item 1 from Population: Include'}));
    expect(edits()['picots.population.inclusion']).toEqual(['Two', 'Three']);
  });

  it('a cleared criterion and a click on another row removes that row only', async () => {
    const {edits} = mount({'picots.population.inclusion': ['One', 'Two', 'Three']});
    await userEvent.clear(screen.getByDisplayValue('One'));
    await userEvent.click(screen.getByRole('button', {name: 'Remove item 3 from Population: Include'}));
    expect(edits()['picots.population.inclusion']).toEqual(['', 'Two']);
  });

  it('a cleared criterion does not move anything when another control is clicked', async () => {
    mount({'picots.population.inclusion': ['One', 'Two']});
    await userEvent.clear(screen.getByDisplayValue('One'));
    const two = screen.getByDisplayValue('Two');
    await userEvent.click(screen.getByLabelText('Condition'));
    expect(screen.getByDisplayValue('Two')).toBe(two);
    expect(screen.getAllByRole('textbox', {name: /^Population: Include \d$/})).toHaveLength(2);
  });

  it('every criterion row is linked to the list error', async () => {
    mount({'picots.population.inclusion': ['Adults', 'Children']});
    await userEvent.click(screen.getByRole('button', {name: 'Add include criterion for Population'}));
    await userEvent.keyboard(`${'x'.repeat(501)}`);
    await userEvent.tab();
    for (const row of [screen.getByDisplayValue('Adults'), screen.getByDisplayValue('Children'), screen.getByDisplayValue('x'.repeat(501))]) {
      expect(row).toHaveAttribute('aria-invalid', 'true');
      expect(row).toHaveAccessibleDescription('Each item holds at most 500 characters');
    }
  });

  it('General criteria and Study designs have the weight of an element label and no invented letter', () => {
    mount();
    const eligibility = within(region('Eligibility'));
    const chips = eligibility.getAllByText(/^[A-Z]$/).map((chip) => chip.textContent);
    expect(chips).toEqual(['P', 'I', 'C', 'O', 'T', 'S']);
    const element = eligibility.getByText('Population');
    for (const heading of [eligibility.getByText('General criteria'), eligibility.getByText('Study designs')]) {
      expect(heading.className).toContain('text-[13px]');
      expect(heading.className).toContain('font-medium');
      expect(heading.parentElement?.className).toBe(element.parentElement?.className);
    }
    expect(eligibility.getByLabelText('Study designs')).toBeInTheDocument();
  });

  it('the add buttons show a plus and one word, at every width, and keep the full name', () => {
    mount();
    const include = screen.getByRole('button', {name: 'Add include criterion for Population'});
    expect(include).toHaveTextContent(/^IncludeAdd include criterion for Population$/);
    expect(include.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(include.querySelector('[aria-hidden="true"]:not(svg)')).toHaveTextContent('Include');
    expect(screen.getByRole('button', {name: 'Add exclude criterion for Population'})).toHaveTextContent(/^Exclude/);
    expect(include.parentElement).toHaveClass('-ml-2.5', 'flex');
    expect(include.parentElement).not.toHaveClass('flex-wrap');
  });

  it('shows chapters and the title by size, and no grip or minimum height on short answers', () => {
    mount();
    expect(screen.getByRole('heading', {level: 2, name: 'Methods'})).toHaveClass('text-lg', 'font-semibold');
    expect(screen.getByLabelText('Title')).toHaveClass('text-2xl', 'font-semibold');
    expect(region('Methods')).toHaveClass('py-10');
    const shortAnswer = screen.getByLabelText('Study selection');
    expect(shortAnswer).toHaveClass('min-h-8');
    expect(shortAnswer.className).not.toMatch(/min-h-(?!8\b)/);
    expect(screen.getByLabelText('Rationale').className).not.toMatch(/min-h-(?!8\b)/);
  });

  it('a rare field typed behind More details does not move or remount, also after a save', async () => {
    const {probe} = mount();
    const registration = within(region('Registration'));
    await userEvent.click(registration.getByRole('button', {name: 'More details'}));
    const plans = registration.getByLabelText('Publication plans');
    await userEvent.type(plans, 'A journal');
    await act(async () => {
      await (probe.doc as ProtocolDocumentApi).save('note');
    });
    expect(screen.getByLabelText('Publication plans')).toBe(plans);
    expect(plans).toHaveValue('A journal');
    expect(registration.getByRole('button', {name: 'More details (1 filled)'})).toBeInTheDocument();
  });

  it('shows an impossible date as the text it is', () => {
    mount({'protocol_metadata.search_date_from': '2026-02-30', 'protocol_metadata.search_date_to': '2026-13-45'});
    for (const label of ['Search from', 'Search to']) expect(screen.getByLabelText(label)).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Search from')).toHaveValue('2026-02-30');
    expect(screen.getByLabelText('Search to')).toHaveValue('2026-13-45');
  });

  it('shows a one-line field with a stored line break whole and keeps the break on edit', () => {
    mount({'protocol_metadata.language_restrictions': 'English\nPortuguese'});
    const languages = screen.getByLabelText('Languages');
    expect(languages.tagName).toBe('TEXTAREA');
    expect(languages).toHaveValue('English\nPortuguese');
    fireEvent.change(languages, {target: {value: 'English\nPortuguese\nSpanish'}});
    expect(languages).toHaveValue('English\nPortuguese\nSpanish');
  });

  it('keeps the line breaks of a stored title as they are', () => {
    mount({review_title: 'One\nTwo'});
    const title = screen.getByLabelText('Title');
    expect(title).toHaveValue('One\nTwo');
    fireEvent.change(title, {target: {value: 'One\nTwo!'}});
    expect(title).toHaveValue('One\nTwo!');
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
      review_type: 'diagnostic',
    });
    const rail = screen.getByRole('navigation', {name: 'Protocol outline'});
    expect(within(rail).getByRole('button', {name: /Research question/})).toHaveTextContent('Done');
    expect(within(rail).getByRole('button', {name: /Methods/})).toHaveTextContent('4 left');
    fireEvent.change(screen.getByLabelText('Study selection'), {target: {value: 'Two reviewers'}});
    expect(within(rail).getByRole('button', {name: /Methods/})).toHaveTextContent('3 left');
    fireEvent.change(screen.getByLabelText('Title'), {target: {value: ''}});
    expect(within(rail).getByRole('button', {name: /Research question/})).toHaveTextContent('1 left');
  });

  it('the outline counts registration apart: to register, then Done', () => {
    mount();
    const registration = () =>
      within(screen.getByRole('navigation', {name: 'Protocol outline'})).getByRole('button', {name: /^Registration/});
    expect(registration().textContent).toBe('Registration, 7 to register');
    fireEvent.change(screen.getByLabelText('Contact name'), {target: {value: 'Ana Souza'}});
    expect(registration().textContent).toBe('Registration, 6 to register');
  });

  it('a registration with nothing open says Done', () => {
    const keys = protocolReadWith({}).needs.filter((need) => need.section === 'registration').map((need) => need.key as ProtocolFieldKey);
    mount(Object.fromEntries(keys.map((key) => [key, sampleValue(key)])));
    const rail = screen.getByRole('navigation', {name: 'Protocol outline'});
    expect(within(rail).getByRole('button', {name: /^Registration/}).textContent).toBe('Registration, Done');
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
    // a read-only list of chips has no input: its label names the list
    const keywords = screen.getByRole('list', {name: 'Keywords'});
    expect(within(keywords).getByText('kw')).toBeInTheDocument();
    expect(document.querySelector('label[for="review_keywords"]')).toBeNull();
    for (const select of screen.getAllByRole('combobox')) expect(select).toBeDisabled();
    for (const toggle of screen.getAllByRole('switch')) expect(toggle).toBeDisabled();
    expect(screen.queryByRole('button', {name: /^(Remove|Add)/})).toBeNull();
    expect(screen.getByRole('group', {name: 'Population: Include'})).toContainElement(screen.getByDisplayValue('Adults'));
    expect(screen.queryByRole('button', {name: /criterion/})).toBeNull();
  });

  it('a reader reads "Not specified" in an empty field, never a question', async () => {
    mount({}, {can_edit: false});
    for (const button of screen.getAllByRole('button', {name: /^More details/})) await userEvent.click(button);
    const fields = [...document.querySelectorAll<HTMLInputElement>('section input, section textarea')];
    expect(fields.length).toBeGreaterThan(20);
    for (const field of fields) {
      expect(field, field.id).toHaveAttribute('placeholder', 'Not specified');
      // An empty native date would draw its own "mm/dd/yyyy" instead.
      expect(field.type, field.id).not.toBe('date');
    }
    expect(screen.getByRole('combobox', {name: 'Review type'})).toHaveTextContent('Not specified');
    expect(screen.getByRole('combobox', {name: 'Status'})).toHaveTextContent('Not specified');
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

  it('typing renders no part of the outline until a count changes', async () => {
    mount({review_title: 'T'});
    outline.renders = 0;
    await userEvent.type(screen.getByLabelText('Languages'), 'twenty characters!!!');
    await userEvent.type(screen.getByLabelText('Title'), 'more');
    expect(outline.renders).toBe(0);
    fireEvent.change(screen.getByLabelText('Title'), {target: {value: ''}});
    expect(outline.renders).toBeGreaterThan(0);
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
    for (const slot of WAITING) expect(description(slot)).toBeNull();
    expect(more()).toHaveAccessibleName('More details (1 filled)');
    await userEvent.click(more());
    expect(description('comparator_models')).toHaveValue('Placebo');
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
    expect(description('outcomes')).toBeNull();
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
      const go = useGoToField();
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
