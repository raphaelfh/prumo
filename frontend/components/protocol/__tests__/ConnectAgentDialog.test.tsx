import {focusManager, onlineManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {delay, http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));

import {ConnectAgentDialog} from '@/components/protocol/ConnectAgentDialog';
import {addConnectorUrl, CLAUDE_CONNECTORS_URL} from '@/lib/mcp/agentConnection';
import {queryDefaultOptions} from '@/lib/query-client';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';
import type {OAuthConnectionRead} from '@/services/oauthConnectionsService';

settleRequestsBetweenTests();

const CONNECTIONS = '*/api/v1/me/oauth-connections';
const SERVER = 'https://api.test/mcp';
const PROJECT = {id: 'p-123', name: 'Heart failure'};

const row = (over: Partial<OAuthConnectionRead> = {}): OAuthConnectionRead => ({
  id: 'c1',
  client_name: 'Claude',
  scope: 'read_write',
  ai_run: false,
  status: 'active',
  created_at: '2026-12-01T10:00:00Z',
  last_used_at: null,
  expires_at: '2027-03-01T10:00:00Z',
  ...over,
});

const ok = (rows: OAuthConnectionRead[]) => HttpResponse.json({ok: true, data: rows});
const failure = () => HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'boom'}}, {status: 500});

/** Answers in order, the last one repeats; returns the number of requests made so far. */
function connections(...answers: (OAuthConnectionRead[] | 'fail')[]) {
  let calls = 0;
  server.use(
    http.get(CONNECTIONS, () => {
      const answer = answers[Math.min(calls, answers.length - 1)];
      calls += 1;
      return answer === 'fail' ? failure() : ok(answer);
    }),
  );
  return () => calls;
}

const otherWays = () => screen.getByRole('button', {name: 'Other ways to add it'});
const PHONE_LINE = 'On a phone: do this once on a computer. The Claude app has it the next time you sign in there.';
const matchMedia = window.matchMedia;

/** A phone-sized screen: every media query of the phone hook matches. */
function onPhone() {
  window.matchMedia = (query) => ({...matchMedia(query), matches: query.includes('max-width: 639px')});
}

/** The app's own defaults (no refetch on focus, five minutes fresh); only the retry is off, to fail at once. */
function mount(open = true) {
  const client = new QueryClient({defaultOptions: {queries: {...queryDefaultOptions.queries, retry: false}}});
  const tree = (isOpen: boolean) => (
    <QueryClientProvider client={client}>
      <ConnectAgentDialog project={PROJECT} open={isOpen} onOpenChange={() => {}} />
    </QueryClientProvider>
  );
  const view = render(tree(open));
  return {setOpen: (next: boolean) => view.rerender(tree(next))};
}

/** The connection's own line: the copy buttons announce through statuses of their own. */
const status = () => within(screen.getByRole('heading', {name: 'Connection'}).closest('section') as HTMLElement).getByRole('status');
const checkButton = () => screen.getByRole('button', {name: /Check the connection|Checking…/});
const requestButtons = () => screen.queryAllByRole('button', {name: /^Copy request:/});
const again = () => screen.getByRole('button', {name: 'Connect another agent, or connect again'});

const STATES: [string, OAuthConnectionRead[], string][] = [
  ['none', [], 'None yet.'],
  ['editing', [row()], 'Claude can read and edit.'],
  ['read-only', [row({scope: 'read'})], 'Claude can read, and send problem reports.'],
];

beforeEach(() => vi.stubEnv('VITE_API_URL', 'https://api.test'));
afterEach(() => {
  vi.stubEnv('VITE_API_URL', '');
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  window.matchMedia = matchMedia;
});

describe('ConnectAgentDialog', () => {
  const cursor = (id: string, over: Partial<OAuthConnectionRead> = {}) =>
    row({id, client_name: 'Cursor', created_at: '2026-11-01T10:00:00Z', ...over});

  it('one line for each other connection, and how to let the newest one edit when it can only read', async () => {
    connections([row({id: 'new', scope: 'read', created_at: '2026-12-10T10:00:00Z'}), cursor('old')]);
    mount();

    await waitFor(() => expect(status()).toHaveTextContent('Cursor can read and edit.'));
    expect(screen.getByText(/^Claude can read, and send problem reports\. To let it edit, connect prumo again from Claude/)).toBeInTheDocument();
    expect(screen.queryByText(/^More connections/)).toBeNull();
  });

  it('two other lines, then a count; no way to edit when the newest connection is the one shown', async () => {
    connections([
      cursor('shown', {created_at: '2026-12-20T10:00:00Z'}),
      cursor('a', {client_name: 'App A', scope: 'read', created_at: '2026-11-04T10:00:00Z'}),
      cursor('b', {client_name: 'App B', created_at: '2026-11-03T10:00:00Z'}),
      cursor('c', {client_name: 'App C', scope: 'read'}),
      cursor('d', {client_name: 'App D', scope: 'read'}),
      cursor('gone', {client_name: 'App E', status: 'revoked'}),
    ]);
    mount();

    expect(await screen.findByText('App A can read, and send problem reports.')).toBeInTheDocument();
    expect(screen.getByText('App B can read and edit.')).toBeInTheDocument();
    expect(screen.getByText('More connections: 2.')).toBeInTheDocument();
    expect(screen.queryByText(/App [CDE]/)).toBeNull();
    expect(screen.queryByText(/To let it edit/)).toBeNull();
  });

  it('says that the connection covers every project of the person', async () => {
    connections([]);
    mount();
    expect(screen.getByText('The connection covers every project you belong to.')).toBeInTheDocument();
  });

  it('none: shows the three steps and the one button, with the other ways closed', async () => {
    connections([]);
    mount();

    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));
    expect(screen.getByRole('link', {name: 'Open Claude'})).toHaveAttribute('href', addConnectorUrl(SERVER, false));
    expect(screen.getByText('Sign in to prumo and tick "Edit project setup"')).toBeInTheDocument();
    expect(otherWays()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(SERVER)).toBeNull();
    expect(screen.queryByRole('link', {name: "Open the owner's page"})).toBeNull();
    expect(screen.queryByText(PHONE_LINE)).toBeNull();
    expect(requestButtons()).toHaveLength(0);
  });

  it('the other ways: the address to copy, the owner link and the phone line', async () => {
    connections([]);
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));

    await user.click(otherWays());

    expect(screen.getByRole('link', {name: "Open the owner's page"})).toHaveAttribute('href', addConnectorUrl(SERVER, true));
    expect(screen.getByText(/Or add it yourself/)).toBeInTheDocument();
    expect(screen.getByText(SERVER)).toBeInTheDocument();
    expect(screen.getAllByText(PHONE_LINE)).toHaveLength(1);
    await user.click(screen.getByRole('button', {name: 'Copy address'}));
    expect(writeText).toHaveBeenCalledWith(SERVER);
  });

  it('on a phone says so above the button, without opening anything', async () => {
    onPhone();
    connections([]);
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));

    const line = screen.getByText(PHONE_LINE);
    const open = screen.getByRole('link', {name: 'Open Claude'});
    expect(line.compareDocumentPosition(open) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(otherWays());
    expect(screen.getAllByText(PHONE_LINE)).toHaveLength(1);
  });

  it('opens the other ways when Claude cannot reach the address the link would carry', async () => {
    vi.stubEnv('VITE_API_URL', '');
    connections([]);
    mount();

    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));
    expect(otherWays()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', {name: 'Copy address'})).toBeInTheDocument();
  });

  it('editing: names the connection, hides the set-up steps and offers two requests with the project name', async () => {
    connections([row()]);
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText');
    mount();

    await waitFor(() => expect(status()).toHaveTextContent('Claude can read and edit.'));
    expect(screen.getByText(/Connected Dec 1, 2026\. Access ends Mar 1, 2027\./)).toBeInTheDocument();
    expect(screen.getByText(/Never used/)).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'Open Claude'})).toBeNull();
    expect(screen.queryByText('Add prumo in Claude')).toBeNull();

    expect(requestButtons()).toHaveLength(2);
    for (const button of requestButtons()) await user.click(button);
    expect(writeText).toHaveBeenCalledTimes(2);
    for (const [text] of writeText.mock.calls) {
      expect(text).toContain('"Heart failure"');
      expect(text).toContain('p-123');
    }
    expect(writeText.mock.calls[1][0]).toContain('save it after I say yes');
  });

  it('read-only: says so, how to fix it, and offers only the request that reads', async () => {
    connections([row({scope: 'read'})]);
    mount();

    await waitFor(() => expect(status()).toHaveTextContent('Claude can read, and send problem reports.'));
    expect(screen.getByRole('link', {name: "Open Claude's connectors"})).toHaveAttribute('href', CLAUDE_CONNECTORS_URL);
    expect(screen.getByText(/connect prumo again from Claude and tick "Edit project setup"/)).toBeInTheDocument();
    expect(requestButtons()).toHaveLength(1);
    expect(screen.getByRole('button', {name: 'Copy request: See what is missing'})).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'Open Claude'})).toBeNull();
  });

  it('shows the name the app gave itself as text and claims no product', async () => {
    connections([row({client_name: '<b>Cursor</b> $&'})]);
    mount();

    await waitFor(() => expect(status()).toHaveTextContent('<b>Cursor</b> $& can read and edit.'));
    expect(screen.getByRole('dialog').querySelector('b')).toBeNull();
  });

  it('checks again when the window comes back, and the steps give way to the result', async () => {
    connections([], [row()]);
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));
    expect(screen.getByRole('link', {name: 'Open Claude'})).toBeInTheDocument();

    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));

    await waitFor(() => expect(status()).toHaveTextContent('Claude can read and edit.'));
    expect(screen.queryByRole('link', {name: 'Open Claude'})).toBeNull();
  });

  it('the button checks again and stays where it was, with focus', async () => {
    connections([], [row()]);
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));
    const button = checkButton();

    await user.click(button);

    await waitFor(() => expect(status()).toHaveTextContent('Claude can read and edit.'));
    expect(checkButton()).toBe(button);
    expect(document.activeElement).toBe(button);
  });

  it('reads again when it is opened again, although the answer is still fresh', async () => {
    connections([], [row()]);
    const dialog = mount();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));

    dialog.setOpen(false);
    dialog.setOpen(true);

    await waitFor(() => expect(status()).toHaveTextContent('Claude can read and edit.'));
  });

  it('reads nothing while it is closed', async () => {
    const calls = connections([]);
    mount(false);
    await act(() => delay(30));

    expect(calls()).toBe(0);
  });

  it.each(STATES.slice(1))('%s: keeps the way to connect Claude, closed', async (_name, rows, line) => {
    connections(rows);
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent(line));
    expect(again()).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('link', {name: 'Open Claude'})).toBeNull();

    await user.click(again());

    expect(screen.getByRole('link', {name: 'Open Claude'})).toHaveAttribute('href', addConnectorUrl(SERVER, false));
    expect(screen.getByText('Sign in to prumo and tick "Edit project setup"')).toBeInTheDocument();
  });

  it('none: shows the steps once, not behind a second control', async () => {
    connections([]);
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));

    expect(screen.queryByRole('button', {name: 'Connect another agent, or connect again'})).toBeNull();
  });

  it('read-only with another app: the advice names it, and says where Claude does it', async () => {
    connections([row({scope: 'read', client_name: 'Cursor $&'})]);
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('Cursor $& can read, and send problem reports.'));

    expect(
      screen.getByText(
        'To let it edit, connect prumo again from Cursor $& and tick "Edit project setup". In Claude: open your connectors, select prumo, choose Disconnect, then Connect.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', {name: "Open Claude's connectors"})).toHaveAttribute('href', CLAUDE_CONNECTORS_URL);
  });

  it('a check that finds the same says so where it is announced', async () => {
    let calls = 0;
    server.use(
      http.get(CONNECTIONS, async () => {
        calls += 1;
        if (calls > 1) await delay(30);
        return ok([]);
      }),
    );
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));
    expect(status()).not.toHaveTextContent('Checked.');

    await user.click(checkButton());
    await waitFor(() => expect(status()).toHaveTextContent('None yet. Checked.'));
    // The next check takes the words away, so that they are news again when it ends.
    await user.click(checkButton());
    expect(status()).not.toHaveTextContent('Checked.');
    await waitFor(() => expect(status()).toHaveTextContent('None yet. Checked.'));
  });

  it('a check that fails again is announced again', async () => {
    let calls = 0;
    server.use(
      http.get(CONNECTIONS, async () => {
        calls += 1;
        if (calls === 1) return ok([row()]);
        await delay(30);
        return failure();
      }),
    );
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('Claude can read and edit.'));
    await user.click(checkButton());
    await waitFor(() => expect(status()).toHaveTextContent('Could not check the connection.'));

    await user.click(checkButton());

    await waitFor(() => expect(status()).toHaveTextContent('Checking…'));
    await waitFor(() => expect(status()).toHaveTextContent('Could not check the connection.'));
  });

  it('writes an old last use as a date of the same kind as the others on its line', async () => {
    connections([row({last_used_at: '2026-01-05T00:30:00Z'})]);
    mount();

    expect(await screen.findByText('Connected Dec 1, 2026. Access ends Mar 1, 2027. Last used Jan 5, 2026')).toBeInTheDocument();
  });

  it('says on the button that it is checking again, and asks only once', async () => {
    let calls = 0;
    // The second check stays open until both clicks are in: with a timed answer
    // a slow machine clicks after it, which is a new check and not a repeat.
    let answerSecond = () => {};
    const secondHeld = new Promise<void>((resolve) => {
      answerSecond = resolve;
    });
    server.use(
      http.get(CONNECTIONS, async () => {
        calls += 1;
        if (calls > 1) await secondHeld;
        return ok([]);
      }),
    );
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));

    await user.click(checkButton());
    await waitFor(() => expect(checkButton()).toHaveTextContent('Checking…'));
    expect(checkButton()).toHaveAttribute('aria-disabled', 'true');
    await user.click(checkButton());
    answerSecond();

    await waitFor(() => expect(checkButton()).toHaveTextContent('Check the connection'));
    expect(calls).toBe(2);
  });

  it('checking is announced and is not shown as none', async () => {
    server.use(
      http.get(CONNECTIONS, async () => {
        await delay(50);
        return ok([]);
      }),
    );
    mount();

    expect(status()).toHaveTextContent('Checking…');
    expect(screen.queryByText('None yet.')).toBeNull();
    expect(screen.queryByRole('link', {name: 'Open Claude'})).toBeNull();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));
  });

  it('a failed check says so and offers another try, also after an earlier success', async () => {
    const calls = connections([row()], 'fail', [row()]);
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('Claude can read and edit.'));

    await user.click(checkButton());
    await waitFor(() => expect(status()).toHaveTextContent('Could not check the connection.'));
    expect(screen.queryByText(/can read and edit/)).toBeNull();
    expect(screen.queryByText(/Access ends/)).toBeNull();
    expect(requestButtons()).toHaveLength(0);
    expect(screen.queryByRole('link', {name: 'Open Claude'})).toBeNull();

    await user.click(checkButton());
    await waitFor(() => expect(status()).toHaveTextContent('Claude can read and edit.'));
    expect(calls()).toBe(3);
  });

  it('keeps the set-up steps when the first check failed, also while trying again', async () => {
    let calls = 0;
    server.use(
      http.get(CONNECTIONS, async () => {
        calls += 1;
        if (calls > 1) await delay(50);
        return failure();
      }),
    );
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('Could not check the connection.'));
    expect(screen.getByRole('link', {name: 'Open Claude'})).toBeInTheDocument();

    await user.click(checkButton());
    await waitFor(() => expect(status()).toHaveTextContent('Checking…'));
    expect(screen.getByRole('link', {name: 'Open Claude'})).toBeInTheDocument();
    await waitFor(() => expect(status()).toHaveTextContent('Could not check the connection.'));
  });

  it('a check clicked while offline fails and says so', async () => {
    connections([row()]);
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('Claude can read and edit.'));
    await user.click(checkButton());
    await waitFor(() => expect(status()).toHaveTextContent('Checked.'));

    act(() => onlineManager.setOnline(false));
    server.use(http.get(CONNECTIONS, () => HttpResponse.error()));
    await user.click(checkButton());

    await waitFor(() => expect(status()).toHaveTextContent('Could not check the connection.'));
    expect(status()).not.toHaveTextContent('Checked.');
  });

  it.each(STATES.slice(1))('%s, then a failed check: the way to connect Claude stays', async (_name, rows, line) => {
    connections(rows, 'fail');
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent(line));

    await user.click(checkButton());
    await waitFor(() => expect(status()).toHaveTextContent('Could not check the connection.'));

    await user.click(again());
    expect(screen.getByRole('link', {name: 'Open Claude'})).toBeInTheDocument();
  });

  it('opens with focus on the dialog, not on a button that the steps then push down', async () => {
    connections([]);
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));

    expect(document.activeElement).toBe(screen.getByRole('dialog'));
  });

  it('says what a write becomes and where to see it', async () => {
    connections([]);
    mount();

    const text = await screen.findByText(/What your agent writes is saved at once/);
    expect(text).toHaveTextContent('Versions');
    expect(text).toHaveTextContent('Written by an AI agent');
  });

  it.each(STATES)('%s: sends other apps to Settings, Integrations', async (_name, rows, line) => {
    connections(rows);
    mount();

    await waitFor(() => expect(status()).toHaveTextContent(line));
    const link = screen.getByRole('link', {name: 'Settings, Integrations'});
    expect(link).toHaveAttribute('href', '/settings?tab=integrations');
    expect(link.closest('p')).toHaveTextContent('See and end your connections in Settings, Integrations.');
    expect(screen.getByRole('dialog').textContent).not.toMatch(/token/i);
  });

  it('another agent: its token steps and its own config, and no word on sign-ins', async () => {
    connections([]);
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('None yet.'));
    for (const name of ['claude.ai', 'Claude Code', 'Cursor', 'VS Code / Copilot', 'Gemini CLI', 'Codex', 'Windsurf'])
      expect(screen.getByRole('radio', {name})).toBeInTheDocument();

    await user.click(screen.getByRole('radio', {name: 'Cursor'}));

    expect(screen.queryByRole('link', {name: 'Open Claude'})).toBeNull();
    expect(screen.getByRole('link', {name: 'Open Settings'})).toHaveAttribute('href', '/settings?tab=integrations');
    expect(screen.getByText('Add prumo to Cursor')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent(`"url": "${SERVER}"`);
    expect(screen.getByRole('dialog')).toHaveTextContent('Bearer <YOUR_PRUMO_TOKEN>');
    // A token is not a sign-in: "None yet." would read as a failure.
    expect(screen.queryByRole('heading', {name: 'Connection'})).toBeNull();
    expect(requestButtons()).toHaveLength(2);

    await user.click(screen.getByRole('radio', {name: 'claude.ai'}));
    expect(status()).toHaveTextContent('None yet.');
  });

  it('with a connection, another agent is set up under "connect another", and the connection stays in view', async () => {
    connections([row()]);
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('Claude can read and edit.'));
    await user.click(again());
    await user.click(screen.getByRole('radio', {name: 'Codex'}));
    expect(screen.getByText('Add prumo to Codex')).toBeInTheDocument();
    expect(status()).toHaveTextContent('Claude can read and edit.');
    expect(requestButtons()).toHaveLength(2);
  });

  it('a token agent gets both requests also beside a read-only sign-in, and after a check that failed', async () => {
    connections([row({scope: 'read'})], 'fail');
    const user = userEvent.setup();
    mount();
    await waitFor(() => expect(status()).toHaveTextContent('Claude can read, and send problem reports.'));
    expect(requestButtons()).toHaveLength(1);
    await user.click(again());
    await user.click(screen.getByRole('radio', {name: 'Codex'}));
    expect(requestButtons()).toHaveLength(2);
    await user.click(checkButton());
    await waitFor(() => expect(status()).toHaveTextContent('Could not check the connection.'));
    expect(requestButtons()).toHaveLength(2);
  });

  it.each(STATES)('%s: every link opens a new tab', async (_name, rows, line) => {
    connections(rows);
    mount();
    await waitFor(() => expect(status()).toHaveTextContent(line));
    if (rows.length > 0) await userEvent.click(again());
    await userEvent.click(otherWays());

    for (const link of screen.getAllByRole('link')) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    }
  });

  it.each(STATES)('%s: never says approved', async (_name, rows, line) => {
    connections(rows);
    mount();
    await waitFor(() => expect(status()).toHaveTextContent(line));

    expect(screen.getByRole('dialog').textContent).not.toMatch(/approved/i);
  });
});
