import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {TooltipProvider} from '@/components/ui/tooltip';
import {t} from '@/lib/copy';

vi.mock('@/services/llmConnectionsService', () => ({
  fetchMyConnections: vi.fn(),
  fetchProviders: vi.fn(),
  fetchProjectConnections: vi.fn(),
  addConnection: vi.fn(),
  deleteMyConnection: vi.fn(),
  verifyMyConnection: vi.fn(),
}));
vi.mock('@/services/llmEngineService', () => ({fetchLlmEngine: vi.fn()}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {toast} from 'sonner';

import {fetchLlmEngine} from '@/services/llmEngineService';
import * as svc from '@/services/llmConnectionsService';
import {AiConnectionsSection} from '@/components/user/AiConnectionsSection';

const OPENAI = {
  id: 'openai', label: 'OpenAI', description: 'GPT models', docs_url: 'https://platform.openai.com/api-keys',
  needs_host: false, key_optional: false, scopes: ['project', 'user'], global_key_available: false, is_default: true,
};
const GOOGLE = {...OPENAI, id: 'google', label: 'Google', description: 'Gemini models', docs_url: 'https://aistudio.google.com/app/apikey', is_default: false};
const HOST = {...OPENAI, id: 'openai_compatible', label: 'Custom host', needs_host: true, key_optional: true, scopes: ['user'], docs_url: null, is_default: false};
const ROW = {
  id: 'c1', scope: 'user', provider: 'openai', label: 'mine', base_url: null, has_api_key: true,
  allowed_models: [], capabilities: {output_mode: null, models_seen: []}, validation_status: 'unverified',
  last_validated_at: null, last_used_at: null, created_by_name: null, created_at: '2026-09-13T00:00:00Z',
} as never;

function Where() {
  const {pathname, search} = useLocation();
  return <output data-testid="url">{pathname + search}</output>;
}
const keyBox = () => screen.findByLabelText('Key');
const save = () => screen.getByRole('button', {name: 'Save key'});
const choose = async (name: RegExp) => {
  await userEvent.click(screen.getByRole('combobox', {name: 'AI company'}));
  await userEvent.click(screen.getByRole('option', {name}));
};

/** `from`: the work that sent the person here. */
function renderSection(from?: string) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}});
  return render(
    <MemoryRouter initialEntries={[{pathname: '/settings', search: '?tab=integrations', state: from && {returnTo: from}}]}>
      <QueryClientProvider client={client}><TooltipProvider><AiConnectionsSection /><Where /></TooltipProvider></QueryClientProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(fetchLlmEngine).mockResolvedValue({ok: false, error: new Error('no project')});
  vi.mocked(svc.fetchProviders).mockResolvedValue({ok: true, data: [OPENAI, GOOGLE, HOST] as never});
});

describe('AiConnectionsSection', () => {
  describe('adding a key', () => {
    beforeEach(() => {
      vi.mocked(svc.fetchMyConnections).mockResolvedValue({ok: true, data: []});
    });

    it('the page leads with the form for somebody who has no key, and says what a key is', async () => {
      renderSection();
      expect(await screen.findByRole('heading', {level: 2, name: 'Add an AI key'})).toBeInTheDocument();
      expect(await keyBox()).toBeInTheDocument();
      expect(screen.getByText(/The company charges that account for what the AI does/)).toBeInTheDocument();
      expect(screen.getByText(/Only the AI runs that you start use it/)).toBeInTheDocument();
      expect(screen.getByRole('link', {name: 'Get a key from OpenAI'})).toHaveAttribute('href', OPENAI.docs_url);
    });

    it('chooses the company a new project uses, for somebody who came by themselves', async () => {
      renderSection();
      expect(await screen.findByRole('combobox', {name: 'AI company'})).toHaveTextContent('OpenAI');
      expect(screen.getByRole('combobox')).toHaveAccessibleDescription('Not sure? Keep OpenAI: a new project uses it.');
      expect(fetchLlmEngine).not.toHaveBeenCalled();
    });

    it("chooses the company of the project the person came from, and says when another one does not help", async () => {
      vi.mocked(fetchLlmEngine).mockResolvedValue({ok: true, data: {default: {}, effective: {provider: 'google'}, availability: {}} as never});
      renderSection('/projects/p1/extraction/a1');
      const company = await screen.findByRole('combobox', {name: 'AI company'});
      await waitFor(() => expect(company).toHaveTextContent('Google'));
      expect(company).toHaveAccessibleDescription('This project uses Google. Not sure? Keep it.');
      expect(screen.getByRole('link', {name: 'Get a key from Google'})).toBeInTheDocument();
      await choose(/OpenAI/);
      expect(company).toHaveAccessibleDescription(
        'This project uses Google. A key from OpenAI helps only after one of its models is chosen.',
      );
    });

    it('says that prumo pays for data extraction on a company it has a key of', async () => {
      vi.mocked(svc.fetchProviders).mockResolvedValue({ok: true, data: [{...OPENAI, global_key_available: true}] as never});
      renderSection();
      expect(await screen.findByText(/prumo already pays for data extraction on OpenAI/)).toBeInTheDocument();
    });

    it('asks for the key alone, stores it under the company and leads back to the work', async () => {
      vi.mocked(svc.addConnection).mockResolvedValue({ok: true, data: 'works'});
      renderSection('/projects/p1/extraction/a1?section=methods');
      expect(await keyBox()).toHaveAttribute('autocomplete', 'off');
      expect(save()).toBeDisabled();
      await userEvent.type(await keyBox(), ' sk-test ');
      vi.mocked(svc.fetchMyConnections).mockResolvedValue({ok: true, data: [ROW]});
      await userEvent.click(save());
      expect(svc.addConnection).toHaveBeenCalledWith(null, {provider: 'openai', label: 'OpenAI', api_key: 'sk-test', base_url: null, allowed_models: []});
      const said = await screen.findByText('The OpenAI key is saved, and OpenAI accepted it.');
      expect(said).toHaveFocus();
      expect(screen.queryByLabelText('Key')).toBeNull();
      await userEvent.click(screen.getByRole('button', {name: 'Back to your work'}));
      expect(screen.getByTestId('url')).toHaveTextContent('/projects/p1/extraction/a1?section=methods');
    });

    it('offers no way back to somebody who was sent by nobody', async () => {
      vi.mocked(svc.addConnection).mockResolvedValue({ok: true, data: 'unchecked'});
      renderSection();
      await userEvent.type(await keyBox(), 'sk-test');
      await userEvent.click(save());
      expect(await screen.findByText('The OpenAI key is saved, but prumo could not check it now.')).toBeInTheDocument();
      expect(screen.queryByRole('button', {name: 'Back to your work'})).toBeNull();
    });

    it('a key the company refuses is said at the field, with what was pasted still there', async () => {
      vi.mocked(svc.addConnection).mockResolvedValue({ok: true, data: 'refused'});
      renderSection();
      await userEvent.type(await keyBox(), 'sk-tes');
      await userEvent.click(save());
      expect(await screen.findByRole('alert')).toHaveTextContent('OpenAI did not accept this key, so it was not saved. Copy the whole key and try again.');
      expect(await keyBox()).toBeInvalid();
      expect(await keyBox()).toHaveValue('sk-tes');
      expect(save()).toBeEnabled();
    });

    it("a key that was not stored says the server's reason", async () => {
      vi.mocked(svc.addConnection).mockResolvedValue({ok: false, error: new Error('You already have a key for OpenAI')});
      renderSection();
      await userEvent.type(await keyBox(), 'sk-test');
      await userEvent.click(save());
      expect(await screen.findByRole('alert')).toHaveTextContent('The key was not saved: You already have a key for OpenAI');
    });

    it('asks a name and an address only for a host of their own, where the key may be left out', async () => {
      vi.mocked(svc.addConnection).mockResolvedValue({ok: true, data: 'works'});
      renderSection();
      await keyBox();
      expect(screen.queryByLabelText(t('llmConnections', 'hostLabel'))).toBeNull();
      await choose(/Custom host/);
      expect(screen.queryByRole('link', {name: /Get a key/})).toBeNull();
      expect(screen.getByLabelText(t('llmConnections', 'hostLabel'))).toHaveAccessibleDescription(t('llmConnections', 'hostHint'));
      await userEvent.type(screen.getByLabelText('Name'), 'Lab');
      expect(save()).toBeDisabled();
      await userEvent.type(screen.getByLabelText(t('llmConnections', 'hostLabel')), 'https://h/v1');
      await userEvent.click(save());
      expect(svc.addConnection).toHaveBeenCalledWith(null, {provider: 'openai_compatible', label: 'Lab', api_key: null, base_url: 'https://h/v1', allowed_models: []});
    });
  });

  it('somebody with a key sees their list first, and is offered only the companies without one', async () => {
    vi.mocked(svc.fetchMyConnections).mockResolvedValue({ok: true, data: [ROW]});
    renderSection();
    expect(await screen.findByRole('heading', {level: 2, name: 'Your AI keys'})).toBeInTheDocument();
    const item = (await screen.findByText('mine')).closest('li');
    expect(item).toHaveTextContent('OpenAI');
    expect(item).toHaveTextContent('Not checked');
    expect(screen.queryByLabelText('Key')).toBeNull();
    await userEvent.click(await screen.findByRole('button', {name: 'Add an AI key'}));
    await userEvent.click(screen.getByRole('combobox', {name: 'AI company'}));
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      expect.stringContaining('Google'),
      expect.stringContaining('Custom host'),
    ]);
  });

  it.each([
    ['unauthorized', 'OpenAI does not accept this key. Remove it and add a new one.'],
    ['unreachable', 'prumo could not check the key at OpenAI. Try again later.'],
  ])('a check that ends %s says what to do', async (error, said) => {
    vi.mocked(svc.fetchMyConnections).mockResolvedValue({ok: true, data: [ROW]});
    vi.mocked(svc.verifyMyConnection).mockResolvedValue({
      ok: true, data: {validation_status: 'failed', output_mode: null, models_seen: [], error},
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', {name: t('llmConnections', 'verifyAria')}));
    expect(svc.verifyMyConnection).toHaveBeenCalledWith('c1');
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(said));
  });

  it('a providers read failure shows the load-error line and its retry refetches both reads', async () => {
    vi.mocked(svc.fetchMyConnections).mockResolvedValue({ok: true, data: []});
    vi.mocked(svc.fetchProviders)
      .mockReset()
      .mockResolvedValueOnce({ok: false, error: new Error('x')})
      .mockResolvedValue({ok: true, data: [OPENAI, HOST] as never});
    renderSection();
    await userEvent.click(await screen.findByRole('button', {name: t('llmConnections', 'retry')}));
    expect(await keyBox()).toBeInTheDocument();
    expect(svc.fetchProviders).toHaveBeenCalledTimes(2);
    expect(svc.fetchMyConnections).toHaveBeenCalledTimes(2);
  });

  it('says, without a click, that prumo pays for protocol drafts on a provider', async () => {
    vi.mocked(svc.fetchMyConnections).mockResolvedValue({ok: true, data: []});
    vi.mocked(svc.fetchProviders).mockResolvedValue({
      ok: true,
      data: [{...OPENAI, id: 'anthropic', label: 'Anthropic', global_key_available: false, draft_key_available: true}] as never,
    });
    renderSection();
    expect(await screen.findByText('prumo pays for AI drafts of a protocol on Anthropic. Screening and extraction on it need a key of your own or of the project.')).toBeInTheDocument();
  });

  it('renders the load-error line with a retry that refetches', async () => {
    vi.mocked(svc.fetchMyConnections).mockResolvedValueOnce({ok: false, error: new Error('x')}).mockResolvedValue({ok: true, data: [ROW]});
    renderSection();
    await waitFor(() => expect(screen.getByText(t('llmConnections', 'listLoadError'))).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', {name: t('llmConnections', 'retry')}));
    await waitFor(() => expect(screen.getByText('mine')).toBeInTheDocument());
  });

  it('remove confirms then deletes', async () => {
    vi.mocked(svc.fetchMyConnections).mockResolvedValue({ok: true, data: [ROW]});
    vi.mocked(svc.deleteMyConnection).mockResolvedValue({ok: true, data: {deleted: true, id: 'c1'}});
    renderSection();
    await waitFor(() => expect(screen.getByText('mine')).toBeInTheDocument());
    await userEvent.click(screen.getByRole('button', {name: t('llmConnections', 'removeAria')}));
    await userEvent.click(screen.getByRole('button', {name: t('llmConnections', 'removeConfirm')}));
    await waitFor(() => expect(svc.deleteMyConnection).toHaveBeenCalledWith('c1'));
  });

  it('loading renders h-8 skeleton rows inside the group', () => {
    vi.mocked(svc.fetchMyConnections).mockReturnValue(new Promise(() => {}));
    const {container} = renderSection();
    const list = screen.getByRole('list', {name: t('llmConnections', 'listLoading')});
    expect(container.firstElementChild).toContainElement(list);
    const skeletons = list.querySelectorAll('.animate-pulse');
    expect(skeletons).toHaveLength(2);
    skeletons.forEach((s) => expect(s).toHaveClass('h-8'));
  });

  it('the load error keeps its destructive line, with a ghost Retry, inside the group', async () => {
    vi.mocked(svc.fetchMyConnections).mockResolvedValue({ok: false, error: new Error('x')});
    const {container} = renderSection();
    const line = await screen.findByText(t('llmConnections', 'listLoadError'));
    expect(line).toHaveClass('text-[13px]', 'text-destructive');
    expect(container.firstElementChild).toContainElement(line);
    const retry = screen.getByRole('button', {name: t('llmConnections', 'retry')});
    expect(retry).toHaveClass('active:bg-foreground/10');
    expect(retry).not.toHaveClass('border');
  });

});
