/** Extraction before the form is known, and when the project has none: an unread list is never "no form". */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const m = vi.hoisted(() => ({templates: vi.fn(), member: vi.fn(), answer: () => {}}));
vi.mock('@/integrations/supabase/client', () => ({supabase: {auth: {getUser: vi.fn()}}}));
vi.mock('@/hooks/hitl/useProjectTemplates', () => ({
  useProjectTemplates: () => m.templates(), useInvalidateProjectTemplates: () => vi.fn(),
  useGlobalTemplateCatalogue: () => ({data: [], isPending: false}),
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'user-1'}, loading: false})}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => m.member()}));
vi.mock('@/hooks/extraction/useTemplateRepublish', () => ({useTemplateConfigCaches: () => ({invalidateAfterImport: vi.fn()})}));
vi.mock('@/hooks/protocol/useReviewType', () => ({useReviewType: () => null}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));
vi.mock('@/services/articlesService', () => ({fetchProjectArticles: async () => ({ok: true, data: []})}));
vi.mock('@/components/extraction/EngineGear', () => ({EngineGear: () => null}));
vi.mock('@/components/hitl/HITLArticleTable', () => ({HITLArticleTable: () => <div data-testid="table-stub" />}));
vi.mock('@/components/hitl/HITLExportDialog', () => ({HITLExportDialog: () => null}));
vi.mock('@/components/extraction/TemplateConfigEditor', () => ({TemplateConfigEditor: () => <div data-testid="editor-stub" />}));
vi.mock('@/components/extraction/dialogs', () => ({
  ImportTemplateDialog: ({open}: {open: boolean}) => (open ? <div data-testid="import-open" /> : null),
  CreateCustomTemplateDialog: ({open, onOpenChange, onTemplateCreated}: {open: boolean; onOpenChange: (open: boolean) => void; onTemplateCreated: (id: string) => void}) => {
    m.answer = () => onTemplateCreated('tpl-1');
    return open ? <div data-testid="create-open"><button onClick={() => onOpenChange(false)}>close</button></div> : null;
  },
}));

import {ExtractionInterface} from '@/components/extraction/ExtractionInterface';

const TEMPLATE = {id: 'tpl-1', name: 'T', kind: 'extraction', is_active: true};
const templates = (over: object = {}) => ({data: [], isError: false, refetch: vi.fn(), ...over});
const member = (role: string | null, loading = false) =>
  ({role, isManager: role === 'manager', loading, reload: vi.fn()});
const TABS = ['extraction', 'dashboard', 'analysis', 'configuration'];
const OTHERS = 'The project manager has not set up the form yet.';

const Address = () => <output data-testid="address">{useLocation().search}</output>;
function view(tab = 'extraction') {
  return render(
    <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
      <MemoryRouter initialEntries={[`/?extractionTab=${tab}`]}><ExtractionInterface projectId="p1" /><Address /></MemoryRouter>
    </QueryClientProvider>,
  );
}
const noSetUp = () => {
  expect(screen.queryByTestId('extraction-open-create')).toBeNull();
  expect(screen.queryByText(OTHERS)).toBeNull();
};

beforeEach(() => {
  m.templates.mockReturnValue(templates());
  m.member.mockReturnValue(member('manager'));
});

describe('ExtractionInterface without a form', () => {
  it.each(TABS)('lets a manager set the form up on the spot (%s)', async (tab) => {
    view(tab);
    await userEvent.click(screen.getByTestId('extraction-open-import'));
    expect(screen.getByTestId('import-open')).toBeInTheDocument();
    await userEvent.click(screen.getByTestId('extraction-open-create'));
    expect(screen.getByTestId('create-open')).toBeInTheDocument();
  });

  it.each(['reviewer', 'viewer', 'consensus'])('tells a %s who sets it up', (role) => {
    m.member.mockReturnValue(member(role));
    view();
    expect(screen.getByText(OTHERS)).toBeInTheDocument();
    expect(screen.queryByTestId('extraction-open-create')).toBeNull();
  });

  it('shows neither while the role is read, and Retry when it could not be', async () => {
    m.member.mockReturnValue(member(null, true));
    const first = view();
    expect(screen.getByTestId('member-role-loading')).toBeInTheDocument();
    noSetUp();
    first.unmount();
    const failed = member(null);
    m.member.mockReturnValue(failed);
    view();
    noSetUp();
    await userEvent.click(screen.getByRole('button', {name: /try again/i}));
    expect(failed.reload).toHaveBeenCalledTimes(1);
  });
});

describe('ExtractionInterface once a form was created', () => {
  const create = async () => {
    await userEvent.click(screen.getByTestId('extraction-open-create'));
    m.templates.mockReturnValue(templates({data: [TEMPLATE]}));
  };

  it.each(TABS)('opens its set-up, where the first question is written (%s)', async (tab) => {
    view(tab);
    await create();
    act(() => m.answer());
    expect(screen.getByTestId('address')).toHaveTextContent('?extractionTab=configuration');
    expect(screen.getByTestId('editor-stub')).toBeInTheDocument();
  });

  it('takes nobody there who closed the dialog before the answer came', async () => {
    view();
    await create();
    await userEvent.click(screen.getByRole('button', {name: 'close'}));
    act(() => m.answer());
    expect(screen.getByTestId('address')).toHaveTextContent('?extractionTab=extraction');
  });
});

describe('ExtractionInterface before the form is known', () => {
  it.each(TABS)('shows a skeleton, never the set-up (%s)', (tab) => {
    m.templates.mockReturnValue(templates({data: undefined}));
    view(tab);
    expect(screen.getByTestId('extraction-form-loading')).toBeInTheDocument();
    noSetUp();
  });

  it.each(TABS)('shows the error with Retry, never a second form over a live one (%s)', async (tab) => {
    const failed = templates({data: undefined, isError: true});
    m.templates.mockReturnValue(failed);
    view(tab);
    noSetUp();
    await userEvent.click(screen.getByRole('button', {name: /try again/i}));
    expect(failed.refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the list when only a later read failed', async () => {
    m.templates.mockReturnValue(templates({data: [TEMPLATE], isError: true}));
    view();
    expect(await screen.findByTestId('table-stub')).toBeInTheDocument();
  });

  it('opens the configuration only for a role that was read', () => {
    m.templates.mockReturnValue(templates({data: [TEMPLATE]}));
    m.member.mockReturnValue(member(null, true));
    view('configuration');
    expect(screen.queryByTestId('editor-stub')).toBeNull();
    expect(screen.getByTestId('member-role-loading')).toBeInTheDocument();
  });
});
