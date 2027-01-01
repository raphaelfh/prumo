import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';
import {TooltipProvider} from '@/components/ui/tooltip';
import {t} from '@/lib/copy';
import type {ZoteroConnection, ZoteroIntegration} from '@/types/zotero';

vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('@/services/zoteroImportService', () => ({
  loadZoteroIntegration: vi.fn(),
  saveZoteroCredentials: vi.fn(),
  testZoteroConnection: vi.fn(),
  disconnectZotero: vi.fn(),
}));

import * as svc from '@/services/zoteroImportService';
import {ZoteroIntegrationSection} from '@/components/project/settings/ZoteroIntegrationSection';

const INTEGRATION: ZoteroIntegration = {id: 'z1', zotero_user_id: '1301234353', library_type: 'user'};
const FROM = '/projects/p1?tab=articles';
const ok = <T,>(data: T) => ({ok: true as const, data});
const failed = {ok: false as const, error: new Error('down')} as never;

const saved = (integration: ZoteroIntegration | null) =>
  vi.mocked(svc.loadZoteroIntegration).mockResolvedValue(ok(integration));
const answers = (connection: ZoteroConnection) =>
  vi.mocked(svc.testZoteroConnection).mockResolvedValue(ok(connection));

function renderSection(importFrom?: string) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider><ZoteroIntegrationSection importFrom={importFrom}/></TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {...view, user: userEvent.setup()};
}

const neverConnected = () => expect(screen.queryByText(/^Connected/)).toBeNull();

beforeEach(() => {
  vi.resetAllMocks();
  saved(null);
  vi.mocked(svc.saveZoteroCredentials).mockResolvedValue(ok(undefined));
  vi.mocked(svc.disconnectZotero).mockResolvedValue(ok(undefined));
});

describe('ZoteroIntegrationSection', () => {
  it('is the Zotero group: h2 title, hint trigger, and the loading skeleton inside it', async () => {
    const {container} = renderSection();
    const title = t('user', 'integrationsZoteroTitle');
    expect(screen.getByRole('heading', {level: 2, name: title})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: t('common', 'fieldHintAria').replace('{{label}}', title)})).toBeInTheDocument();
    expect(container.firstElementChild).toHaveClass('border-t');
    expect(within(container.firstElementChild as HTMLElement).getByRole('status', {name: t('project', 'zoteroLoading')})).toBeInTheDocument();
    await screen.findByLabelText('API Key');
  });

  it('settings that could not be read are not "no account"', async () => {
    vi.mocked(svc.loadZoteroIntegration).mockResolvedValueOnce(failed);
    const {user} = renderSection();
    expect(await screen.findByRole('alert')).toHaveTextContent('prumo could not read your Zotero settings.');
    expect(screen.queryByLabelText('API Key')).toBeNull();
    await user.click(screen.getByRole('button', {name: 'Try again'}));
    expect(await screen.findByLabelText('API Key')).toBeInTheDocument();
  });

  it('reads Connected only once Zotero said yes, and can be disconnected', async () => {
    saved(INTEGRATION);
    let answer!: (value: ReturnType<typeof ok<ZoteroConnection>>) => void;
    vi.mocked(svc.testZoteroConnection).mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const {user} = renderSection();
    expect(await screen.findByText('130...353')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Checking…');
    neverConnected();
    answer(ok({success: true, user_name: 'ana'}));
    expect(await screen.findByText('Connected as ana')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();

    await user.click(screen.getByRole('button', {name: 'Disconnect'}));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Disconnect'}));
    expect(await screen.findByLabelText('API Key')).toBeInTheDocument();
  });

  it.each([
    ['key_refused', 'user', 'Zotero does not accept this API key.'],
    ['other_user', 'user', 'This API key does not belong to this user ID.'],
    ['no_library_access', 'user', 'This API key cannot read your library.'],
    ['no_library_access', 'group', 'This API key cannot read this group.'],
  ] as const)('%s of a %s library: says what is wrong and gives the form back', async (problem, library_type, text) => {
    saved({...INTEGRATION, library_type});
    answers({success: false, problem});
    renderSection();
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    neverConnected();
    expect(screen.getByRole('textbox', {name: library_type === 'group' ? 'Zotero group ID' : 'Zotero User ID'})).toHaveValue('1301234353');
    expect(screen.getByLabelText('API Key')).toHaveValue('');
    expect(screen.getByRole('button', {name: 'Disconnect'})).toBeInTheDocument();
  });

  it.each([
    ['Zotero did not answer', () => answers({success: false, problem: 'no_answer'})],
    ['the check itself failed', () => vi.mocked(svc.testZoteroConnection).mockResolvedValue(failed)],
  ])('%s: says "Not checked", not that the key is wrong', async (_name, arrange) => {
    saved(INTEGRATION);
    arrange();
    const {user} = renderSection();
    expect(await screen.findByText('Not checked')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Your key is saved, but prumo could not check it with Zotero.');
    neverConnected();
    answers({success: true});
    await user.click(screen.getByRole('button', {name: 'Check again'}));
    expect(await screen.findByText('Connected')).toBeInTheDocument();
  });

  it('an earlier yes does not outlive a check that failed', async () => {
    saved(INTEGRATION);
    answers({success: true});
    const {user} = renderSection();
    await screen.findByText('Connected');
    vi.mocked(svc.testZoteroConnection).mockResolvedValue(failed);
    await user.click(screen.getByRole('button', {name: 'Check again'}));
    expect(await screen.findByText('Not checked')).toBeInTheDocument();
    neverConnected();
  });

  it('a wrong key keeps what was typed; the right one connects and takes the focus', async () => {
    const {user} = renderSection();
    const connect = await screen.findByRole('button', {name: 'Connect to Zotero'});
    expect(connect).toBeDisabled();
    await user.type(screen.getByRole('textbox', {name: 'Zotero User ID'}), ' 1301234353 ');
    await user.type(screen.getByLabelText('API Key'), 'wrong');
    saved(INTEGRATION);
    answers({success: false, problem: 'key_refused'});
    await user.click(connect);
    expect(await screen.findByRole('alert')).toHaveTextContent('Zotero does not accept this API key.');
    expect(svc.saveZoteroCredentials).toHaveBeenCalledWith({zoteroUserId: '1301234353', apiKey: 'wrong', libraryType: 'user'});
    expect(screen.getByLabelText('API Key')).toHaveValue('wrong');
    neverConnected();

    answers({success: true, user_name: 'ana'});
    await user.clear(screen.getByLabelText('API Key'));
    await user.type(screen.getByLabelText('API Key'), 'right{Enter}');
    const badge = await screen.findByText('Connected as ana');
    await waitFor(() => expect(badge.parentElement).toHaveFocus());
    expect(svc.testZoteroConnection).toHaveBeenCalledTimes(2);
  });

  it('a key that was not saved says so in the form', async () => {
    vi.mocked(svc.saveZoteroCredentials).mockResolvedValue(failed);
    const {user} = renderSection();
    await user.type(await screen.findByRole('textbox', {name: 'Zotero User ID'}), '1');
    await user.type(screen.getByLabelText('API Key'), 'k{Enter}');
    expect(await screen.findByRole('alert')).toHaveTextContent('Your key was not saved. Try again.');
  });

  it('a group library asks for the ID of the group', async () => {
    const {user} = renderSection();
    await user.click(await screen.findByRole('combobox', {name: 'Library type'}));
    await user.click(await screen.findByRole('option', {name: 'Group library'}));
    expect(screen.getByRole('textbox', {name: 'Zotero group ID'})).toHaveAccessibleDescription(
      'The number in the web address of the group on zotero.org',
    );
  });

  it('shows and hides the key', async () => {
    const {user} = renderSection();
    const apiKey = await screen.findByLabelText('API Key');
    expect(apiKey).toHaveAttribute('type', 'password');
    await user.click(screen.getByRole('button', {name: 'Show'}));
    expect(apiKey).toHaveAttribute('type', 'text');
  });
});

describe('for who came from an import', () => {
  it('says why, with the way back; once connected, goes on with the import', async () => {
    const {user} = renderSection(FROM);
    expect(await screen.findByText('To import from Zotero, connect your account here. Then go on with the import.')).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Back to the project'})).toHaveAttribute('href', FROM);
    await user.type(screen.getByRole('textbox', {name: 'Zotero User ID'}), '1301234353');
    saved(INTEGRATION);
    answers({success: true});
    await user.type(screen.getByLabelText('API Key'), 'right{Enter}');
    expect(await screen.findByRole('link', {name: 'Go on with the import'})).toHaveAttribute('href', FROM);
    expect(screen.getByText('Zotero is connected. You can go on with the import.')).toBeInTheDocument();
  });

  it('leads back also while Zotero does not answer', async () => {
    saved(INTEGRATION);
    answers({success: false, problem: 'no_answer'});
    renderSection(FROM);
    expect(await screen.findByText('Not checked')).toBeInTheDocument();
    expect(screen.getByText('You can go on with the import once Zotero is connected.')).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Back to the project'})).toHaveAttribute('href', FROM);
  });

  it('shows no notice otherwise', async () => {
    renderSection();
    await screen.findByLabelText('API Key');
    expect(screen.queryByRole('link', {name: 'Back to the project'})).toBeNull();
  });
});
