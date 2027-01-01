/** The dashboard of both kinds: what it counts, and that it never shows a figure it did not read. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const m = vi.hoisted(() => ({
  scopeIds: {current: [] as string[]},
  role: {current: 'reviewer'},
  auth: vi.fn(), rows: vi.fn(), values: vi.fn(), structure: vi.fn(),
}));
// Envless CI has no VITE_SUPABASE_* — the real client module throws at import.
vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getUser: vi.fn()}}}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => m.auth()}));
vi.mock('@/hooks/extraction/useArticleExtractionValues', () => ({useArticleExtractionValues: () => m.values()}));
vi.mock('@/hooks/extraction/useActiveTemplateStructure', () => ({useActiveTemplateStructure: () => m.structure()}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({role: m.role.current, loading: false})}));
vi.mock('@/services/articlesService', () => ({fetchProjectArticles: () => m.rows()}));
vi.mock('@/services/articleScopeService', () => ({
  fetchArticleScope: async (_p: string, scope: string) => ({
    ok: true,
    data: {scope, ids: m.scopeIds.current, count: m.scopeIds.current.length, screening: 'configured', awaiting_full_text: 0},
  }),
}));

import {ArticleProgressDashboard} from '@/components/hitl/ArticleProgressDashboard';
import {t} from '@/lib/copy';
import type {ListScope} from '@/lib/scope';

const IDS = ['todo', 'opened', 'wip', 'mine', 'consensus', 'pub1', 'pub2', 'pub3'];
const facts = (stage: string | null, values: unknown[] = [], finished = false, ready: boolean | null = null) =>
  ({stage, finished_by_caller: finished, ready_to_compare: ready, others: null, published_unanswered: 0, instances: [{id: 'i'}], values});
const read = (over: object = {}) => ({
  valuesByArticle: new Map([
    ['opened', facts('extract')],
    ['wip', facts('extract', [{}])],
    ['mine', facts('extract', [{}], true)],
    ['consensus', facts('consensus')],
    ['pub1', facts('finalized')], ['pub2', facts('finalized')], ['pub3', facts('finalized')],
    ['elsewhere', facts('finalized')],
  ]),
  isLoading: false, isError: false, isUnavailable: false, refetch: vi.fn(), ...over,
});
const structure = (over: object = {}) => ({entityTypes: [], isLoading: false, isError: false, refetch: vi.fn(), ...over});

function view(scope: ListScope = 'included') {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ArticleProgressDashboard kind="quality_assessment" projectId="p1" templateId="t1" scope={scope} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
/** The tile's label is a term, its figure the definition. */
const tile = async (label: string) => (await screen.findByText(label, {selector: 'dt'})).nextElementSibling;
const noFigures = () => expect(screen.queryByText('Published')).toBeNull();

beforeEach(() => {
  m.scopeIds.current = IDS;
  m.role.current = 'reviewer';
  m.auth.mockReturnValue({user: {id: 'u1'}, loading: false});
  m.rows.mockReset().mockResolvedValue({ok: true, data: [...IDS, 'elsewhere'].map((id) => ({id}))});
  m.values.mockReturnValue(read());
  m.structure.mockReturnValue(structure());
});

describe('ArticleProgressDashboard', () => {
  it('counts published, in consensus and left, of the articles in scope only', async () => {
    view();
    expect(await tile('Included articles')).toHaveTextContent('8');
    expect(await tile('Published')).toHaveTextContent(/^338% of the articles$/);
    expect(await tile('In consensus')).toHaveTextContent(/^1$/);
    expect(await tile('Still to do')).toHaveTextContent(/^4Not in consensus yet$/);
  });

  it('breaks them down by the statuses of the list; one that was merely opened is to do', async () => {
    view();
    const list = await screen.findByRole('list');
    expect(within(list).getAllByRole('listitem').map((el) => el.textContent)).toEqual([
      'To do2', 'In progress1', 'You finished1', 'In consensus1', 'Published3',
    ]);
  });

  it('adds what is ready to compare for somebody the server tells it', async () => {
    m.values.mockReturnValue(read({valuesByArticle: new Map([
      ['opened', facts('extract', [], false, true)], ['mine', facts('extract', [{}], true, false)],
    ])}));
    view();
    const list = await screen.findByRole('list');
    expect(within(list).getAllByRole('listitem').map((el) => el.textContent)).toEqual([
      'To do6', 'In progress0', 'You finished1', 'Ready to compare1', 'In consensus0', 'Published0',
    ]);
    expect(screen.getByText(t('hitl', 'dashboardReadyNote'))).toBeInTheDocument();
  });

  it('gives a viewer nothing to do: what is not in consensus is not finished yet', async () => {
    m.role.current = 'viewer';
    view();
    const list = await screen.findByRole('list');
    expect(within(list).getAllByRole('listitem').map((el) => el.textContent)).toEqual([
      'Not finished yet4', 'In consensus1', 'Published3',
    ]);
    expect(await tile('Not finished yet')).toHaveTextContent(/^4/);
    expect(screen.queryByText(t('hitl', 'dashboardOwnNote'))).toBeNull();
  });

  it.each([
    ['all', 'All articles in the project'],
    ['external', 'Articles selected elsewhere'],
  ] as const)('names the set it counts (%s)', async (scope, label) => {
    view(scope);
    expect(await tile(label)).toHaveTextContent('8');
  });

  it('shows the way to the articles when there are none', async () => {
    m.scopeIds.current = [];
    view('all');
    expect(await screen.findByRole('button', {name: t('hitl', 'noArticlesAction')})).toBeInTheDocument();
    noFigures();
  });

  it.each([
    ['the user is looked up', () => m.auth.mockReturnValue({user: null, loading: true})],
    ['the progress loads', () => m.values.mockReturnValue(read({isLoading: true}))],
    ['the articles load', () => m.rows.mockReturnValue(new Promise(() => {}))],
  ])('shows a skeleton while %s', async (_name, arrange) => {
    arrange();
    view();
    expect(await screen.findByTestId('dashboard-skeleton')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    noFigures();
  });

  it.each(['values', 'structure'] as const)('a failed read of the %s is an error, and Retry reads only it again', async (failed) => {
    const values = read({isError: failed === 'values'});
    const tree = structure({isError: failed === 'structure'});
    m.values.mockReturnValue(values);
    m.structure.mockReturnValue(tree);
    view();
    expect(await screen.findByText(t('hitl', 'progressError'))).toBeInTheDocument();
    noFigures();
    await userEvent.click(screen.getByRole('button', {name: /try again/i}));
    expect((failed === 'values' ? values : tree).refetch).toHaveBeenCalledTimes(1);
    expect((failed === 'values' ? tree : values).refetch).not.toHaveBeenCalled();
  });

  it('a failed read of the articles is an error, and Retry brings the figures', async () => {
    m.rows.mockResolvedValueOnce({ok: false, error: new Error('down')});
    const values = read();
    m.values.mockReturnValue(values);
    view();
    expect(await screen.findByText(t('hitl', 'articlesError'))).toBeInTheDocument();
    noFigures();
    await userEvent.click(screen.getByRole('button', {name: /try again/i}));
    await waitFor(async () => expect(await tile('Included articles')).toHaveTextContent('8'));
    expect(values.refetch).not.toHaveBeenCalled();
  });

  it('says so without a signed-in user', async () => {
    m.auth.mockReturnValue({user: null, loading: false});
    view();
    expect(await screen.findByText(t('extraction', 'progressUnavailable'))).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /try again/i})).toBeNull();
    noFigures();
  });
});
