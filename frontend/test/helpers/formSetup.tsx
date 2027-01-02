/**
 * The real editor of Form setup, with its queues, its Undo and the leave question, against a server that keeps
 * what it is sent. The test file mocks the modules; `supabaseStub` is its sign-in and its reads.
 */
import {QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse, type HttpResponseResolver} from 'msw';
import {MemoryRouter, Route, Routes} from 'react-router';
import {toast} from 'sonner';
import {v5} from 'uuid';
import {expect, vi} from 'vitest';

import {TemplateConfigEditor} from '@/components/extraction/TemplateConfigEditor';
import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {TooltipProvider} from '@/components/ui/tooltip';
import {resetTemplateFieldInsertQueueForTests} from '@/hooks/extraction/useInsertTemplateField';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {templateEntityTypesKeys} from '@/lib/query-keys/extraction';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {anyUnsavedTemplate, clearAllTemplateSaves} from '@/stores/templateSaves';
import {server} from '@/test/mocks/server';

// cmdk scrolls the selected option into view; jsdom has no layout.
Element.prototype.scrollIntoView = vi.fn();

export type Row = Record<string, unknown> & {id: string};
export type User = ReturnType<typeof userEvent.setup>;

export const choices = (...values: string[]) => values.map((value) => ({value, label: value}));
export const question = (id: string, label: string, more: object = {}): Row => ({
  id,
  entity_type_id: 's1',
  name: label.toLowerCase(),
  label,
  description: null,
  field_type: 'text',
  is_required: false,
  allowed_values: null,
  allowed_units: null,
  unit: null,
  sort_order: Number(id.slice(1)),
  ...more,
});
export const section = (id: string, label: string, fields: Row[], parent: string | null = null) => ({
  id,
  name: id,
  label,
  description: null,
  cardinality: 'one',
  entry_label: null,
  parent_entity_type_id: parent,
  sort_order: Number(id.slice(1)),
  fields,
});

export const form = {
  sections: [] as Record<string, unknown>[],
  /** While set, every read of the list waits for it. */
  answers: null as Promise<void> | null,
  /** While set, every read of the draft's state waits for it: the list is there before. */
  status: null as Promise<void> | null,
  /** While true, every read of the list fails. */
  unread: false,
  /** The writes, in the order the server got them. */
  writes: [] as [string, string, unknown][],
  /** How the server fails the next writes of a kind: with a status, or `lost`, when it did the work and no answer came. */
  fails: [] as {method: string; how: number | 'lost' | 'offline'; times: number}[],
  /** While set, every delete waits for it. */
  deletes: null as Promise<void> | null,
  /** While set, every new question waits for it. */
  inserts: null as Promise<void> | null,
  /** While set, every move waits for it. */
  moves: null as Promise<void> | null,
};

export const fieldsOf = (sectionId: string) => form.sections.find(({id}) => id === sectionId)?.fields as Row[] | undefined;
export const fields = () => form.sections.flatMap((row) => row.fields as Row[]);
export const labels = () => fields().map(({label}) => label);
const byPlace = <T extends Record<string, unknown>>(rows: T[]) =>
  [...rows].sort((a, b) => Number(a.sort_order) - Number(b.sort_order));
/** The names as the form lists them: by section, then by place. */
export const inOrder = () =>
  byPlace(form.sections).flatMap((row) => byPlace(row.fields as Row[])).map(({label}) => label);
export const ofKind = (method: string) => form.writes.filter(([kind]) => kind === method).map(([, id, body]) => [id, body]);

const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const no = (status: number) =>
  HttpResponse.json({ok: false, error: {code: 'REFUSED', message: `No ${status}`}}, {status});

const answer =
  (method: string, work: (id: string, body: Record<string, unknown>) => unknown): HttpResponseResolver =>
  async ({params, request}) => {
    const body = request.method === 'DELETE' ? null : ((await request.json()) as Record<string, unknown>);
    const fail = form.fails.find((other) => other.method === method && other.times > 0);
    if (fail) fail.times -= 1;
    if (fail?.how === 'offline') return HttpResponse.error();
    const id = String(params.id ?? '');
    form.writes.push([method, id, body]);
    if (typeof fail?.how === 'number') return no(fail.how);
    const data = work(id, body ?? {});
    if (fail?.how === 'lost') return HttpResponse.error();
    return data === undefined ? no(404) : ok(data);
  };

const BASE = '*/api/v1/projects/p1/templates/t1';

/** Before each test: a form of two sections, and nothing typed. */
export function resetForm(): void {
  vi.clearAllMocks();
  clearAllTemplateSaves();
  resetTemplateFieldInsertQueueForTests();
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  Object.assign(form, {answers: null, status: null, unread: false, writes: [], fails: [], deletes: null, inserts: null, moves: null});
  form.sections = [
    section('s1', 'Study', [
      question('f1', 'Country', {field_type: 'select', allowed_values: choices('Brazil', 'Chile')}),
      question('f2', 'Dose', {field_type: 'number', allowed_units: ['mg'], unit: 'mg'}),
      question('f3', 'Age'),
    ]),
    section('s2', 'Results', [question('f4', 'Effect', {entity_type_id: 's2'})]),
  ];
  server.use(
    http.get(`${BASE}/config-status`, async () => {
      await form.status;
      return ok({has_pending_changes: true, pending_change_count: 1, active_version: 1, discard_available: true});
    }),
    http.patch(
      `${BASE}/fields/:id`,
      answer('PATCH', (id, body) => {
        const row = fields().find((field) => field.id === id);
        return row && Object.assign(row, body);
      }),
    ),
    http.post(`${BASE}/fields`, async (info) => {
      await form.inserts;
      return answer('POST', (_id, {request_id: requestId, ...body}) => {
        // The server makes the id from the request, so the same one finds what it made.
        const id = v5('t1', String(requestId));
        const made = fields().find((row) => row.id === id);
        if (made) return made;
        const row = {...question('f0', ''), ...body, id} as Row;
        fieldsOf(String(body.entity_type_id))?.push(row);
        return fieldsOf(String(body.entity_type_id)) && row;
      })(info);
    }),
    http.post(`${BASE}/fields/reorder`, async (info) => {
      await form.moves;
      return answer('REORDER', (_id, {updates}) => {
        for (const {id, sort_order} of updates as {id: string; sort_order: number}[])
          Object.assign(fields().find((row) => row.id === id) ?? {}, {sort_order});
        return {};
      })(info);
    }),
    http.delete(`${BASE}/fields/:id`, async (info) => {
      await form.deletes;
      return answer('DELETE', (gone) => {
        for (const row of form.sections) row.fields = (row.fields as Row[]).filter(({id}) => id !== gone);
        return {id: gone, deleted: true};
      })(info);
    }),
    http.delete(`${BASE}/sections/:id`, async (info) => {
      await form.deletes;
      return answer('DELETE', (gone) => {
        form.sections = form.sections.filter((row) => row.id !== gone && row.parent_entity_type_id !== gone);
        return {id: gone, deleted: true};
      })(info);
    }),
    http.post(
      `${BASE}/sections`,
      answer('SECTION', (_id, {request_id: requestId, sort_order: position, ...body}) => {
        const id = v5('t1', String(requestId));
        const made = form.sections.find((row) => row.id === id);
        if (made) return made;
        const last = Math.max(0, ...form.sections.map((row) => Number(row.sort_order)));
        const row = {...section('s0', '', []), ...body, id, sort_order: position ?? last + 1};
        form.sections.push(row);
        return row;
      }),
    ),
  );
}

function Away() {
  const go = useGuardedNavigate();
  return (
    <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => go('/away')}>
      Away
    </button>
  );
}

let client: AppQueryClient;
/** Reads the list again, as after an edit elsewhere. */
export const readAgain = () => act(() => client.invalidateQueries({queryKey: templateEntityTypesKeys.byTemplate('t1')}));
export async function open(): Promise<User> {
  client = new AppQueryClient({
    defaultOptions: {...queryDefaultOptions, queries: {...queryDefaultOptions.queries, retry: false}},
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/form']}>
          <Away />
          <Routes>
            <Route path="/form" element={<TemplateConfigEditor projectId="p1" templateId="t1" templateName="Form" />} />
            <Route path="/away" element={<p>elsewhere</p>} />
          </Routes>
          <LeaveGuardDialog />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', {name: 'Country'});
  return userEvent.setup();
}

export const select = (user: User, label: string) => user.click(screen.getByRole('button', {name: label}));
export const optionBox = () => screen.getByLabelText(t('extraction', 'optionAdd'), {selector: 'input'});
export const unitBox = () => screen.getByLabelText(t('extraction', 'unitAdd'), {selector: 'input'});
export const typeSelect = () => screen.getByLabelText(t('extraction', 'inspectorTypeLabel'));
export const undoButton = () => screen.getByRole('button', {name: new RegExp(`^${t('templateConfig', 'undoAction')}`)});
const named = (key: 'actionsForFieldAria', label: string) => t('extraction', key).replace('{{label}}', label);
export const removeQuestion = async (user: User, label: string) => {
  await user.click(screen.getByRole('button', {name: named('actionsForFieldAria', label)}));
  await user.click(await screen.findByRole('menuitem', {name: t('extraction', 'deleteField')}));
};
/** A group says that all in it goes too. */
const isRemove = (name: string) =>
  [t('extraction', 'removeButton'), t('templateConfig', 'deleteRepeatingGroup')].includes(name);
export const removeSection = async (user: User, label: string) => {
  await user.click(screen.getByRole('button', {name: `${t('extraction', 'gridSectionActions')} — ${label}`}));
  await user.click(await screen.findByRole('menuitem', {name: isRemove}));
};
export const help = () => screen.getByLabelText(t('extraction', 'inspectorDescriptionLabel'));
export const add = async (user: User, label: string) => {
  await user.click(screen.getByTestId('template-grid-add-field-s1'));
  await user.type(screen.getByLabelText(t('extraction', 'gridNewFieldAria')), `${label}{Enter}{Escape}`);
};
/** An edit of 'Country' that the server refuses. */
export const refuseOne = async (user: User) => {
  form.fails = [{method: 'PATCH', how: 500, times: 1}];
  await select(user, 'Country');
  await user.click(screen.getByLabelText(t('extraction', 'inspectorRequiredSwitch')));
  await screen.findByText(t('templateConfig', 'changeNotSavedMark'));
};
/** The Undo of the last message that offered one. */
export const messageUndo = () => {
  const offered = vi.mocked(toast).mock.calls.at(-1)?.[1]?.action as {onClick: () => void} | undefined;
  act(() => offered?.onClick());
};
export const settled = () => waitFor(() => expect(anyUnsavedTemplate()).toBe(false));
/** Leaving asks nothing, and goes. */
export const leavesFreely = async (user: User) => {
  await user.click(screen.getByRole('button', {name: 'Away'}));
  expect(await screen.findByText('elsewhere')).toBeInTheDocument();
};
