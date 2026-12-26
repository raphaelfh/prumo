import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {VersionsDialog} from '@/components/protocol/VersionsDialog';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import type {ProtocolRead, ProtocolVersionRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';
import type {components} from '@/types/api/schema';

const EXCLUSION_NOTICE = 'Decisions already made keep the reason as it was worded.';
const VERSIONS = '*/api/v1/projects/p1/protocol/versions';
const LABELS = {population: 'Population', index_models: 'Index', comparator_models: 'Comp', outcomes: 'Out', timing: 'T', setting_and_intended_use: 'S'};

const at = (hour: number, minute: number): string => new Date(Date.UTC(2026, 11, 1, hour, minute)).toISOString();

function version(number: number, over: Partial<ProtocolVersionRead> = {}): ProtocolVersionRead {
  return {
    number,
    origin: 'edit',
    author_id: 'u2',
    author_name: 'Ana Souza',
    author_is_member: true,
    agent_connection_id: null,
    agent_name: null,
    note: null,
    restored_from: null,
    protocol_revision: 1,
    changed_fields: ['review_title'],
    created_at: at(9, number),
    ...over,
  };
}

/** Newest first: a restore, an outside change, three writes of one agent, a person who left, a draft, a person with no name, the start. */
const HISTORY: ProtocolVersionRead[] = [
  version(9, {origin: 'restore', restored_from: 3, created_at: at(11, 30)}),
  version(8, {origin: 'external', author_id: null, author_name: null, created_at: at(11, 0)}),
  version(7, {origin: 'agent', agent_connection_id: 'c1', agent_name: 'Claude <b>Desktop</b>', created_at: at(10, 10), changed_fields: ['condition_studied']}),
  version(6, {origin: 'agent', agent_connection_id: 'c1', agent_name: 'Claude <b>Desktop</b>', created_at: at(10, 5), changed_fields: ['review_rationale', 'review_keywords']}),
  version(5, {origin: 'agent', agent_connection_id: 'c1', agent_name: 'Claude <b>Desktop</b>', created_at: at(10, 0)}),
  version(4, {author_name: 'Bruno Lima', author_is_member: false, note: 'Fixed the title', created_at: at(9, 40)}),
  version(3, {origin: 'ai_draft', created_at: at(9, 20), changed_fields: ['review_title', 'condition_studied', 'review_rationale', 'review_keywords']}),
  version(2, {author_id: null, author_name: null, created_at: at(9, 10)}),
  version(1, {origin: 'baseline', author_id: null, author_name: null, changed_fields: [], created_at: at(9, 0)}),
];

type Mark = components['schemas']['ProtocolMarkRead'];

function markOf(number: number, onVersion: number, over: Partial<Mark> = {}): Mark {
  return {
    number,
    kind: 'final',
    version: onVersion,
    amendment: null,
    reason: null,
    author_name: 'Ana Souza',
    author_is_member: true,
    created_at: at(12, number),
    screening_begun: false,
    open_fields: [],
    ...over,
  };
}

const doc = (title: string) => protocolReadWith({review_title: title}).document;

interface Options {
  history?: ProtocolVersionRead[];
  pageSize?: number;
  screeningBeganAt?: string | null;
  /** Oldest first; a page carries those of its own versions. Absent: the previous API. */
  marks?: Mark[];
  values?: Parameters<typeof createProtocolServer>[0];
  read?: Partial<ProtocolRead>;
  details?: (number: number) => Response | Promise<Response> | undefined;
  list?: () => Response | Promise<Response> | undefined;
  /** Runs once the fake server holds the protocol and before the page reads it. */
  beforeRead?: (fake: ReturnType<typeof createProtocolServer>) => void;
}

function mount(options: Options = {}) {
  const history = options.history ?? HISTORY;
  const pageSize = options.pageSize ?? 20;
  const fake = createProtocolServer(options.values ?? {review_title: 'Old title'});
  options.beforeRead?.(fake);
  const requests: string[] = [];
  const detailRequests: number[] = [];
  server.use(
    ...fake.handlers,
    http.get(VERSIONS, ({request}) => {
      requests.push(request.url);
      const custom = options.list?.();
      if (custom) return custom;
      const before = Number(new URL(request.url).searchParams.get('before') ?? Infinity);
      const older = history.filter((item) => item.number < before);
      const items = older.slice(0, pageSize);
      return HttpResponse.json({
        ok: true,
        data: {
          items,
          ...(options.marks && {marks: options.marks.filter((mark) => items.some((item) => item.number === mark.version))}),
          next_before: older.length > items.length ? items[items.length - 1].number : null,
          screening_began_at: options.screeningBeganAt === undefined ? at(9, 50) : options.screeningBeganAt,
        },
      });
    }),
    http.get(`${VERSIONS}/:number`, ({params}) => {
      const number = Number(params.number);
      detailRequests.push(number);
      const custom = options.details?.(number);
      if (custom) return custom;
      const found = history.find((item) => item.number === number);
      if (!found) return HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'no'}}, {status: 404});
      return HttpResponse.json({
        ok: true,
        data: {
          version: found,
          document: doc(number === 3 ? 'Old title' : `Title of v${number}`),
          changes: found.number === 1 ? [] : [{key: 'review_title', before: `Before v${number}`, after: `After v${number}`}],
        },
      });
    }),
  );
  const read = {...fake.read(), labels: LABELS, ...options.read};
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const onOpenChange = vi.fn();
  const probe: {doc: ProtocolDocumentApi | null} = {doc: null};
  function Harness() {
    'use no memo'; // kept: the harness hands the api to the test
    const api = useProtocolDocument('p1', read);
    probe.doc = api;
    return <VersionsDialog doc={api} open onOpenChange={onOpenChange} />;
  }
  render(
    <QueryClientProvider client={queryClient}>
      <Harness />
    </QueryClientProvider>,
  );
  return {fake, probe, onOpenChange, queryClient, requests, detailRequests};
}

const dialog = () => screen.getByRole('dialog');
const list = () => within(dialog()).getByRole('list', {name: 'Versions'});
const row = (text: RegExp | string) => within(list()).getByRole('button', {name: text});
/** Waits for the list, then hands back the comparison beside it. */
const loaded = async () => {
  await within(dialog()).findByRole('list', {name: 'Versions'});
  return within(dialog()).getByRole('region', {name: 'Comparison'});
};

async function open(options: Options = {}) {
  const mounted = mount(options);
  await within(dialog()).findByRole('list', {name: 'Versions'});
  return mounted;
}

describe('VersionsDialog', () => {
  it('words every origin as what happened, never as approval', async () => {
    mount();
    await loaded();
    const view = within(list());
    expect(view.getByText('Restored from v3')).toBeInTheDocument();
    expect(view.getByText("Changed outside prumo's editor")).toBeInTheDocument();
    expect(view.getByText('Written by an AI agent')).toBeInTheDocument();
    expect(view.getAllByText('Edited').length).toBeGreaterThan(0);
    expect(view.getByText('Drafted with AI')).toBeInTheDocument();
    expect(view.getByText('Starting point')).toBeInTheDocument();
    // the agent names itself: whatever it wrote is shown as text, never as markup
    await userEvent.click(within(list()).getByRole('button', {name: /3 writes/}));
    expect(view.getAllByText(/Claude <b>Desktop<\/b>/).length).toBeGreaterThan(0);
    expect(dialog().querySelector('b')).toBeNull();
    expect(dialog().textContent).not.toMatch(/approv/i);
  });

  it('names an author who left and says so; an unknown author is unknown', async () => {
    mount();
    await loaded();
    const left = row(/^v4\b/);
    expect(within(left).getByText(/Bruno Lima \(left the project\)/)).toBeInTheDocument();
    expect(within(left).getByText('Fixed the title')).toBeInTheDocument();
    expect(within(row(/^v2\b/)).getByText(/Unknown author/)).toBeInTheDocument();
    // a change outside prumo and a starting point have no author to name
    expect(within(row(/^v8\b/)).queryByText(/Unknown author/)).toBeNull();
    expect(within(row(/^v1\b/)).queryByText(/Unknown author/)).toBeNull();
    expect(within(row(/^v9\b/)).getByText(/Ana Souza/)).toBeInTheDocument();
    expect(within(row(/^v9\b/)).getByText(/Dec 1, 2026, 11:30 AM UTC/)).toBeInTheDocument();
  });

  it('names what changed in a version, with the labels of the page', async () => {
    mount();
    await loaded();
    expect(within(row(/^v3\b/)).getByText(/Changed: Title, Condition, Rationale and 1 more/)).toBeInTheDocument();
  });

  it('a confirmed type is said in words', async () => {
    const history = [version(3, {changed_fields: ['review_type']}), version(2), version(1, {origin: 'baseline', changed_fields: []})];
    mount({
      history,
      details: (number) =>
        HttpResponse.json({
          ok: true,
          data: {version: history[3 - number], document: protocolReadWith({review_type: 'interventional'}).document, changes: []},
        }),
    });
    const pane = await loaded();
    expect(await within(pane).findByText('The review type was confirmed: Interventions. No text changed.')).toBeInTheDocument();
    // any other version without changes keeps the plain line
    await userEvent.click(row(/^v2\b/));
    expect(await within(pane).findByText('No text changed in this version.')).toBeInTheDocument();
  });

  it('shows what the chosen version changed, the newest first', async () => {
    mount();
    const pane = await loaded();
    expect(await within(pane).findByText('After v9')).toBeInTheDocument();
    expect(row(/^v9\b/)).toHaveAttribute('aria-current', 'true');
    await userEvent.click(row(/^v4\b/));
    expect(await within(pane).findByText('After v4')).toBeInTheDocument();
    expect(within(pane).getByText('Before v4').tagName).toBe('DEL');
    expect(row(/^v4\b/)).toHaveAttribute('aria-current', 'true');
    expect(row(/^v9\b/)).not.toHaveAttribute('aria-current');
    // the first version has nothing before it
    await userEvent.click(row(/^v1\b/));
    expect(await within(pane).findByText('The protocol as it was stored.')).toBeInTheDocument();
  });

  it('opens a group to its single writes', async () => {
    mount();
    await loaded();
    const group = row(/3 writes/);
    expect(group).toHaveAttribute('aria-expanded', 'false');
    expect(within(list()).queryByRole('button', {name: /^v6/})).toBeNull();
    await userEvent.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'true');
    for (const n of [7, 6, 5]) expect(within(list()).getByRole('button', {name: new RegExp(`^v${n}`)})).toBeInTheDocument();
    await userEvent.click(row(/^v6/));
    expect(row(/^v6/)).toHaveAttribute('aria-current', 'true');
    await userEvent.click(group);
    expect(group).toHaveAttribute('aria-expanded', 'false');
  });

  it('puts the start of screening between the versions around it', async () => {
    mount();
    await loaded();
    const items = within(list()).getAllByRole('listitem');
    const at = items.findIndex((item) => /Screening began Dec 1, 2026, 9:50 AM UTC/.test(item.textContent ?? ''));
    expect(at).toBeGreaterThan(0);
    expect(items[at - 1].textContent).toMatch(/3 writes/);
    expect(items[at + 1].textContent).toMatch(/^v4\b/);
  });

  it('loads older versions on demand', async () => {
    const {requests} = mount({pageSize: 4});
    await loaded();
    expect(within(list()).queryByRole('button', {name: /^v1/})).toBeNull();
    // no divider yet: the history is not all here
    expect(within(dialog()).queryByText(/Screening began/)).toBeNull();
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Load older versions'}));
    await within(list()).findByRole('button', {name: /^v4/});
    expect(requests.at(-1)).toContain('before=6');
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Load older versions'}));
    await within(list()).findByRole('button', {name: /^v1/});
    expect(within(dialog()).queryByRole('button', {name: 'Load older versions'})).toBeNull();
  });

  describe('the marks', () => {
    const entry = (name: RegExp) => row(name).closest('li') as HTMLElement;
    const linesUnder = (name: RegExp) => within(within(entry(name)).getByRole('list', {name: 'Marks'})).getAllByRole('listitem');

    it('shows the marks under their version, for every member', async () => {
      const marks = [
        markOf(1, 2),
        markOf(2, 2, {kind: 'withdrawn', author_name: 'Bruno Lima', author_is_member: false}),
        markOf(3, 3),
        markOf(4, 4, {kind: 'amendment', amendment: 1, reason: 'A reviewer found a gap.', author_name: null}),
      ];
      await open({marks, read: {can_edit: false}});
      expect(linesUnder(/^v2\b/).map((line) => line.textContent)).toEqual([
        'Marked as final by Ana Souza on Dec 1, 2026, 12:01 PM UTC',
        'Final mark withdrawn by Bruno Lima (left the project) on Dec 1, 2026, 12:02 PM UTC',
      ]);
      expect(linesUnder(/^v4\b/).map((line) => line.textContent)).toEqual([
        'Amendment 1 by Unknown author on Dec 1, 2026, 12:04 PM UTCA reviewer found a gap.',
      ]);
      expect(within(entry(/^v9\b/)).queryByRole('list', {name: 'Marks'})).toBeNull();
    });

    it('says Reason not given, that screening had begun, and what was open', async () => {
      const marks = [
        markOf(1, 3, {screening_begun: true, open_fields: ['review_rationale', 'protocol_metadata.funding', 'gone_field']}),
        markOf(2, 4, {kind: 'amendment', amendment: 1, open_fields: ['review_rationale']}),
      ];
      await open({marks});
      expect(linesUnder(/^v3\b/)[0]).toHaveTextContent('Screening had begun.');
      expect(linesUnder(/^v3\b/)[0]).toHaveTextContent('Open at that time: Rationale, Funding');
      expect(linesUnder(/^v3\b/)[0]).not.toHaveTextContent('Reason not given');
      expect(linesUnder(/^v4\b/)[0]).toHaveTextContent('Reason not given');
      expect(linesUnder(/^v4\b/)[0]).not.toHaveTextContent('Screening had begun.');
      expect(linesUnder(/^v4\b/)[0]).not.toHaveTextContent('Open at that time');
    });

    it.each([
      ['many characters', 'The registry asked for it. '.repeat(20).trim()],
      ['many short lines', 'a\n'.repeat(59) + 'a'],
    ])('shows three lines of a reason of %s, and the rest on demand', async (_what, long) => {
      const marks = [markOf(1, 3, {kind: 'amendment', amendment: 1, reason: long}), markOf(2, 4, {kind: 'amendment', amendment: 2, reason: 'Short.'})];
      await open({marks});
      const reason = within(linesUnder(/^v3\b/)[0]).getByText(long, {normalizer: (text) => text});
      expect(reason).toHaveClass('line-clamp-3', 'whitespace-pre-wrap');
      await userEvent.click(within(linesUnder(/^v3\b/)[0]).getByRole('button', {name: 'Show more'}));
      expect(reason).not.toHaveClass('line-clamp-3');
      expect(within(linesUnder(/^v4\b/)[0]).queryByRole('button')).toBeNull();
    });

    it('a marked write of an agent stands alone, not in its group', async () => {
      await open({marks: [markOf(1, 6)]});
      expect(linesUnder(/^v6\b/)).toHaveLength(1);
      expect(within(list()).queryByRole('button', {name: /writes/})).toBeNull();
    });

    it('older marks come with older versions', async () => {
      await open({marks: [markOf(1, 2), markOf(2, 8)], pageSize: 4});
      expect(within(list()).getAllByRole('list', {name: 'Marks'})).toHaveLength(1);
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Load older versions'}));
      await within(list()).findByRole('button', {name: /^v4\b/});
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Load older versions'}));
      await within(list()).findByRole('button', {name: /^v1\b/});
      expect(linesUnder(/^v2\b/)).toHaveLength(1);
    });

    it('an API without marks: the list of today', async () => {
      await open();
      expect(within(dialog()).queryByRole('list', {name: 'Marks'})).toBeNull();
      expect(row(/3 writes/)).toBeInTheDocument();
    });
  });

  describe('the list', () => {
    it('says it is loading', async () => {
      mount({list: () => new Promise<Response>(() => undefined) as never});
      expect(await within(dialog()).findByRole('status')).toHaveTextContent('Loading versions');
    });

    it('says it failed and retries', async () => {
      let failing = true;
      mount({list: () => (failing ? HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 500}) : undefined)});
      expect(await within(dialog()).findByText('Could not load the versions.')).toBeInTheDocument();
      failing = false;
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Try again'}));
      expect(await within(list()).findByRole('button', {name: /^v9/})).toBeInTheDocument();
    });

    it('says there are none yet', async () => {
      mount({history: []});
      expect(await within(dialog()).findByText('No versions yet. The first change you save starts the history.')).toBeInTheDocument();
      expect(within(dialog()).queryByRole('button', {name: /Restore/})).toBeNull();
    });
  });

  describe('the comparison', () => {
    it('is a skeleton while it loads, and the list stays usable', async () => {
      const {detailRequests} = mount({details: (n) => (n === 9 ? (new Promise<Response>(() => undefined) as never) : undefined)});
      expect((await within(dialog()).findByText('Loading version')).closest('[role="status"]')).not.toBeNull();
      await userEvent.click(await within(list()).findByRole('button', {name: /^v4/}));
      expect(await within(dialog()).findByText('After v4')).toBeInTheDocument();
      expect(detailRequests).toContain(4);
    });

    it('offers a retry when it fails, and the list stays usable', async () => {
      let failing = true;
      mount({details: (n) => (n === 9 && failing ? HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 500}) : undefined)});
      expect(await within(dialog()).findByText('Could not load this version.')).toBeInTheDocument();
      await userEvent.click(row(/^v4\b/));
      expect(await within(dialog()).findByText('After v4')).toBeInTheDocument();
      await userEvent.click(row(/^v9\b/));
      failing = false;
      await userEvent.click(await within(dialog()).findByRole('button', {name: 'Try again'}));
      expect(await within(dialog()).findByText('After v9')).toBeInTheDocument();
    });

    it('says a version was not found and reloads the list', async () => {
      const {requests} = mount({details: (n) => (n === 9 ? HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'no'}}, {status: 404}) : undefined)});
      expect(await within(dialog()).findByText('This version was not found.')).toBeInTheDocument();
      await waitFor(() => expect(requests.length).toBeGreaterThan(1));
    });

    it('does not offer to restore until the version has loaded', async () => {
      // loading
      mount({values: {review_title: 'Current'}, details: () => new Promise<Response>(() => undefined) as never});
      expect((await within(dialog()).findByText('Loading version')).closest('[role="status"]')).not.toBeNull();
      expect(within(dialog()).queryByRole('button', {name: /^Restore/})).toBeNull();
    });

    it('does not offer to restore a version that failed to load or was not found', async () => {
      mount({details: () => HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 500})});
      await within(dialog()).findByText('Could not load this version.');
      expect(within(dialog()).queryByRole('button', {name: /^Restore/})).toBeNull();
    });

    it('does not offer to restore a version that was not found', async () => {
      mount({details: () => HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'no'}}, {status: 404})});
      await within(dialog()).findByText('This version was not found.');
      expect(within(dialog()).queryByRole('button', {name: /^Restore/})).toBeNull();
    });
  });

  describe('restoring', () => {
    const restoreButton = (n: number) => within(dialog()).findByRole('button', {name: `Restore v${n}`});

    it('says plainly that it makes a new version and that nothing is lost, and what would change', async () => {
      await open({beforeRead: (fake) => fake.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await restoreButton(3));
      const view = within(dialog());
      expect(view.getByRole('heading', {name: 'Restore v3'})).toBeInTheDocument();
      expect(view.getByText(/makes a new version/)).toBeInTheDocument();
      expect(view.getByText(/Nothing is lost/)).toBeInTheDocument();
      const changes = view.getByRole('list', {name: 'Changes the restore would make'});
      expect(within(changes).getByText('New title').tagName).toBe('DEL'); // what the page says now goes
      expect(within(changes).getByText('Old title').tagName).toBe('INS'); // what the version says comes back
    });

    it('says when the AI switch comes back', async () => {
      await open({
        values: {picots_enabled: false, review_title: 'Old title'},
        details: (n) =>
          n === 3
            ? HttpResponse.json({
                ok: true,
                data: {version: HISTORY[6], document: protocolReadWith({picots_enabled: true, review_title: 'Old title'}).document, changes: []},
              })
            : undefined,
      });
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await restoreButton(3));
      expect(within(dialog()).getByText('Sending to the AI will be turned on.')).toBeInTheDocument();
    });

    it('says when the AI switch goes away', async () => {
      await open({
        values: {picots_enabled: true, review_title: 'Old title'},
        details: (n) =>
          n === 3
            ? HttpResponse.json({
                ok: true,
                data: {version: HISTORY[6], document: protocolReadWith({picots_enabled: false, review_title: 'Old title'}).document, changes: []},
              })
            : undefined,
      });
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await restoreButton(3));
      expect(within(dialog()).getByText('Sending to the AI will be turned off.')).toBeInTheDocument();
    });

    it('adds the exclusion notice by the same rule as a save, with no number in it', async () => {
      const values = {'eligibility_criteria.exclusion': ['no children']};
      await open({
        values,
        read: {screening_began_at: '2026-01-01T00:00:00Z'},
        details: () =>
          HttpResponse.json({ok: true, data: {version: HISTORY[6], document: protocolReadWith({}).document, changes: []}}),
      });
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await restoreButton(3));
      expect(within(dialog()).getByText(EXCLUSION_NOTICE)).toBeInTheDocument();
      expect(EXCLUSION_NOTICE).not.toMatch(/\d/);
    });

    it('has no exclusion notice before screening begins', async () => {
      await open({
        values: {'eligibility_criteria.exclusion': ['no children']},
        read: {screening_began_at: null},
        details: () => HttpResponse.json({ok: true, data: {version: HISTORY[6], document: protocolReadWith({}).document, changes: []}}),
      });
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await restoreButton(3));
      expect(within(dialog()).queryByText(EXCLUSION_NOTICE)).toBeNull();
    });

    it('restores as a new version, says so, and closes', async () => {
      const {fake, onOpenChange} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await restoreButton(3));
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v3'}));
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      expect(toast.success).toHaveBeenCalledWith('Restored v3 as a new version');
      expect(fake.stored('review_title')).toBe('Old title');
      expect(fake.versions()).toBe(5);
    });

    it('goes back to the list from the summary without restoring', async () => {
      const {fake} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await restoreButton(3));
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Cancel'}));
      expect(await within(dialog()).findByRole('list', {name: 'Versions'})).toBeInTheDocument();
      expect(fake.versions()).toBe(4);
    });

    it('keeps the summary open and says so when the restore fails', async () => {
      const {fake} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      server.use(http.post('*/api/v1/projects/p1/protocol/versions/3/restore', () => HttpResponse.error()));
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await restoreButton(3));
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v3'}));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not restore this version'));
      expect(within(dialog()).getByRole('heading', {name: 'Restore v3'})).toBeInTheDocument();
      expect(fake.stored('review_title')).toBe('New title');
    });

    it('keeps the summary open when the version is gone (404)', async () => {
      await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      server.use(
        http.post('*/api/v1/projects/p1/protocol/versions/3/restore', () =>
          HttpResponse.json({ok: false, error: {code: 'NOT_FOUND', message: 'no'}}, {status: 404}),
        ),
      );
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await restoreButton(3));
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v3'}));
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not restore this version'));
      expect(within(dialog()).getByRole('heading', {name: 'Restore v3'})).toBeInTheDocument();
    });

    it('does not offer to restore what is already current', async () => {
      await open({values: {review_title: 'Old title'}});
      await userEvent.click(row(/^v3\b/));
      expect(await within(dialog()).findByText('This is the protocol as it is now.')).toBeInTheDocument();
      expect(within(dialog()).queryByRole('button', {name: /^Restore/})).toBeNull();
    });

    it('leaves a member who is not a manager without it, and says why', async () => {
      await open({read: {can_edit: false}, beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      expect(await within(dialog()).findByText('Only project managers can restore a version.')).toBeInTheDocument();
      expect(within(dialog()).queryByRole('button', {name: /^Restore/})).toBeNull();
    });

    it('turns restoring off while there are unsaved edits, and says why', async () => {
      const {probe} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      act(() => (probe.doc as ProtocolDocumentApi).form.setValue('condition_studied', 'typed'));
      await userEvent.click(row(/^v3\b/));
      const button = await restoreButton(3);
      expect(button).toBeDisabled();
      expect(within(dialog()).getByText('Save or discard your edits first. A restore replaces the whole protocol.')).toBeInTheDocument();
      expect(button).toHaveAccessibleDescription(/Save or discard your edits first/);
    });

    it('returns to the list and says so when it was refused because someone saved', async () => {
      const {fake, requests} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await restoreButton(3));
      const before = requests.length;
      fake.duringSave(() => {
        fake.duringSave(null);
        fake.externalWrite({review_title: 'Someone else'});
      });
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v3'}));
      expect(await within(dialog()).findByRole('alert')).toHaveTextContent(/Someone saved changes while you were looking/);
      expect(within(dialog()).getByRole('list', {name: 'Versions'})).toBeInTheDocument();
      await waitFor(() => expect(requests.length).toBeGreaterThan(before));
      expect(fake.versions()).toBe(5); // the other person's save; nothing was restored
    });
  });

  describe('review round 1', () => {
    const refetchWith = async (h: ReturnType<typeof mount>, history: ProtocolVersionRead[], extra: ProtocolVersionRead) => {
      history.unshift(extra);
      await act(async () => {
        await h.queryClient.invalidateQueries({queryKey: protocolKeys.versions('p1')});
      });
      await within(list()).findByRole('button', {name: /^v10\b/});
    };

    it('keeps the version shown when a newer one arrives: the list only gains a row', async () => {
      const history = [...HISTORY];
      const h = mount({history});
      await loaded();
      await within(dialog()).findByText('After v9');
      await refetchWith(h, history, version(10, {created_at: at(12, 0)}));
      expect(row(/^v9\b/)).toHaveAttribute('aria-current', 'true');
      expect(row(/^v10\b/)).not.toHaveAttribute('aria-current');
      expect(within(dialog()).getByText('After v9')).toBeInTheDocument();
    });

    it('keeps the restore target through the whole restore view, and sends that number', async () => {
      const history = [...HISTORY];
      const h = mount({history, beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await loaded();
      await userEvent.click(await within(dialog()).findByRole('button', {name: 'Restore v9'}));
      expect(screen.getByRole('heading', {name: 'Restore v9'})).toBeInTheDocument();
      history.unshift(version(10, {created_at: at(12, 0)}));
      await act(async () => {
        await h.queryClient.invalidateQueries({queryKey: protocolKeys.versions('p1')});
      });
      await waitFor(() => expect(h.requests.length).toBeGreaterThan(1));
      expect(screen.getByRole('heading', {name: 'Restore v9'})).toBeInTheDocument();
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v9'}));
      await waitFor(() => expect(h.fake.requests.some((r) => r.path === 'restore/9')).toBe(true));
      expect(h.fake.requests.some((r) => r.path === 'restore/10')).toBe(false);
    });

    it('shows what a collapsed group changed and when, so an eligibility change is not hidden', async () => {
      mount();
      await loaded();
      const group = row(/3 writes/);
      expect(within(group).getByText(/Changed: Title, Condition, Rationale and 1 more/)).toBeInTheDocument();
      expect(within(group).getByText(/Dec 1, 2026, 10:00 AM UTC to Dec 1, 2026, 10:10 AM UTC/)).toBeInTheDocument();
    });

    it('names eligibility fields first and never folds one into "and n more"', async () => {
      const eligibility = ['picots.population.description', 'picots.outcomes.inclusion', 'study_design.types', 'eligibility_criteria.exclusion'];
      const mixed = version(6, {changed_fields: ['review_title', 'condition_studied', 'review_rationale', 'review_keywords', ...eligibility]});
      const only = version(5, {changed_fields: [...eligibility, 'picots.timing.description']});
      const g2 = version(4, {origin: 'agent', agent_connection_id: 'c9', changed_fields: ['review_title', 'condition_studied', 'review_rationale']});
      const g1 = version(3, {origin: 'agent', agent_connection_id: 'c9', created_at: at(9, 4), changed_fields: ['picots.index_models.description', 'review_keywords']});
      mount({history: [mixed, only, g2, g1]});
      await loaded();
      const text = within(row(/^v6\b/)).getByText(/^Changed:/).textContent as string;
      const shown = text.replace(/ and \d+ more$/, '');
      for (const label of ['Population', 'Out: Include', 'Study designs', 'General criteria: Exclude']) expect(shown).toContain(label);
      expect(shown).not.toContain('Title'); // the others fold, the eligibility fields do not
      expect(text).toMatch(/ and 4 more$/); // the four that are not eligibility
      // all eligibility fields: nothing to fold
      expect(within(row(/^v5\b/)).getByText(/^Changed:/).textContent).not.toMatch(/more/);
    });

    it('moves focus into the restore view, and back to the Restore button on Cancel', async () => {
      await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await within(dialog()).findByRole('button', {name: 'Restore v3'}));
      expect(screen.getByRole('heading', {name: 'Restore v3'})).toHaveFocus();
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Cancel'}));
      await waitFor(() => expect(within(dialog()).getByRole('button', {name: 'Restore v3'})).toHaveFocus());
    });

    it('returns focus to the message when the restore was refused, and to the button on a failure', async () => {
      const {fake} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await within(dialog()).findByRole('button', {name: 'Restore v3'}));
      server.use(http.post('*/api/v1/projects/p1/protocol/versions/3/restore', () => HttpResponse.error()));
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v3'}));
      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      await waitFor(() => expect(within(dialog()).getByRole('button', {name: 'Restore v3'})).toHaveFocus());
      server.use(...fake.handlers);
      fake.duringSave(() => {
        fake.duringSave(null);
        fake.externalWrite({review_title: 'Someone else'});
      });
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v3'}));
      const alert = await within(dialog()).findByRole('alert');
      await waitFor(() => expect(alert).toHaveFocus());
    });

    it('tells a screen reader what is now shown without taking focus from the list', async () => {
      await open();
      await userEvent.click(row(/^v4\b/));
      expect(within(dialog()).getByText('Showing v4: Edited').closest('[role="status"]')).not.toBeNull();
      expect(row(/^v4\b/)).toHaveFocus();
    });

    it('puts names into the copy as they are, in one pass', async () => {
      const tricky = version(5, {
        origin: 'agent',
        agent_connection_id: 'c9',
        agent_name: '$& {{author}}',
        author_name: '{{agent}} $1',
      });
      mount({history: [tricky]});
      await loaded();
      expect(within(row(/^v5\b/)).getByText(/\$& \{\{author\}\} for \{\{agent\}\} \$1/)).toBeInTheDocument();
    });

    it('reads author, membership and agent from the list row once it is loaded', async () => {
      mount({
        details: (n) =>
          n === 9
            ? HttpResponse.json({
                ok: true,
                data: {version: {...HISTORY[0], author_name: 'Detail Name'}, document: doc('Title of v9'), changes: []},
              })
            : undefined,
      });
      const pane = await loaded();
      await within(pane).findByText(/Ana Souza/);
      expect(within(pane).queryByText(/Detail Name/)).toBeNull();
    });

    it('does not flash an empty change list after a restore', async () => {
      const {onOpenChange} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await within(dialog()).findByRole('button', {name: 'Restore v3'}));
      const counts: number[] = [];
      const watch = new MutationObserver(() => {
        const found = document.querySelector('ul[aria-label="Changes the restore would make"]');
        if (found) counts.push(found.querySelectorAll('li').length);
      });
      watch.observe(document.body, {childList: true, subtree: true, characterData: true});
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v3'}));
      await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
      watch.disconnect();
      expect(counts.every((n) => n > 0)).toBe(true);
    });

    it('marks the chosen version with the neutral selection style and a mark that is not a colour', async () => {
      await open();
      const chosen = row(/^v9\b/);
      expect(chosen.className).not.toMatch(/success/);
      expect(chosen.querySelector('svg')).not.toBeNull();
      expect(row(/^v8\b/).querySelector('svg')).toBeNull();
    });
  });

  describe('review round 2: the summary on screen is what is restored', () => {
    const restoreBodies = (fake: ReturnType<typeof createProtocolServer>) =>
      fake.requests.filter((r) => r.path === 'restore/3').map((r) => r.body);

    it('follows the page while it is open, says so, and restores from the base it shows', async () => {
      const {fake, queryClient} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await within(dialog()).findByRole('button', {name: 'Restore v3'}));
      expect(within(dialog()).queryByText(/The protocol changed while this was open/)).toBeNull();
      // a colleague saves and the page takes the newer read
      await act(async () => {
        fake.externalWrite({review_title: 'Third title'});
        queryClient.setQueryData(protocolKeys.document('p1'), fake.read());
      });
      const status = await within(dialog()).findByText(/The protocol changed while this was open, and the summary was updated/);
      expect(status.closest('[role="status"]')).not.toBeNull();
      const changes = within(dialog()).getByRole('list', {name: 'Changes the restore would make'});
      expect(within(changes).getByText('Third title').tagName).toBe('DEL');
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v3'}));
      await waitFor(() => expect(fake.stored('review_title')).toBe('Old title'));
      expect(restoreBodies(fake)).toEqual([{base_version: 5}]);
    });

    it('says there is nothing left to change, and offers no Restore, when the page now equals the version', async () => {
      const {fake, queryClient} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await within(dialog()).findByRole('button', {name: 'Restore v3'}));
      await act(async () => {
        fake.externalWrite({review_title: 'Old title'});
        queryClient.setQueryData(protocolKeys.document('p1'), fake.read());
      });
      expect(await within(dialog()).findByText('This is the protocol as it is now.')).toBeInTheDocument();
      expect(within(dialog()).queryByRole('button', {name: 'Restore v3'})).toBeNull();
      expect(within(dialog()).getByRole('button', {name: 'Cancel'})).toBeInTheDocument();
    });

    it('is refused, and restores nothing, when the server is ahead of the summary on screen', async () => {
      const {fake} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await within(dialog()).findByRole('button', {name: 'Restore v3'}));
      fake.externalWrite({review_title: 'Third title'}); // the page has not heard of it
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v3'}));
      expect(await within(dialog()).findByRole('alert')).toHaveTextContent(/Someone saved changes while you were looking/);
      expect(restoreBodies(fake)).toEqual([{base_version: 4}]); // the base of the summary the person saw
      expect(fake.stored('review_title')).toBe('Third title');
      expect(fake.versions()).toBe(5);
    });

    it('is refused when the read moves between the click and the request', async () => {
      const {fake, queryClient} = await open({beforeRead: (f) => f.externalWrite({review_title: 'New title'})});
      await userEvent.click(row(/^v3\b/));
      await userEvent.click(await within(dialog()).findByRole('button', {name: 'Restore v3'}));
      fake.duringSave(() => {
        fake.duringSave(null);
        fake.externalWrite({review_title: 'Third title'});
        queryClient.setQueryData(protocolKeys.document('p1'), fake.read());
      });
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Restore v3'}));
      expect(await within(dialog()).findByRole('alert')).toBeInTheDocument();
      expect(restoreBodies(fake)).toEqual([{base_version: 4}]);
      expect(fake.stored('review_title')).toBe('Third title');
    });
  });
});
