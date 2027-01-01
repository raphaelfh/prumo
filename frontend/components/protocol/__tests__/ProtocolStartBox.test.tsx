/** The start box: ask for a draft, wait for it, and every way it can be refused or end. */
import {act, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('@/hooks/useProjectMemberRole', async () => (await import('@/test/helpers/memberRole')).memberRoleMock);

import {t} from '@/lib/copy';
import {clearAllStartText, keepStartText, startTextOf, useDismissedDrafts} from '@/stores/protocolStartText';
import {role} from '@/test/helpers/memberRole';
import {aDraft, draftState} from '@/test/helpers/protocolDraft';
import {server} from '@/test/mocks/server';

import {box, closingAsks, draftButton, fillButton, HOUR, mountDraft, onAMovableClock, typeIn} from './draftPage';

beforeEach(() => {
  role.isManager = false;
  clearAllStartText();
  useDismissedDrafts.setState({ownerId: null, ids: []});
});

const ready = async () => waitFor(() => expect(draftButton()).toBeEnabled());
const WAIT = /This can take a few minutes, at most about 10. You can leave this page: the draft goes on, and what you fill in yourself stays./;
const KEEPS = 'Your text is kept. You can start over.';

const HINT = /^Write a question or an idea in plain language./;
const spinner = (wait: HTMLElement) => wait.parentElement?.querySelector('svg.animate-spin');

describe('the start box: asking for a draft', () => {
  it('says what the box takes, in one short hint', async () => {
    mountDraft();
    expect(
      await screen.findByText(
        "Write a question or an idea in plain language. The AI drafts the protocol from it, and you review and change everything.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Your text goes to the AI service that writes the draft.')).toBeInTheDocument();
  });

  it.each([true, false])('while a draft runs (mine: %s): a quiet moving sign, and no hint for a box that is gone', async (mine) => {
    mountDraft({state: {draft: aDraft({mine})}});
    const wait = await screen.findByText(WAIT);
    expect(spinner(wait)).toHaveAttribute('aria-hidden', 'true');
    expect(spinner(wait)).toHaveClass('motion-reduce:animate-none');
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it.each(['', '   \n'])('nothing typed (%j): says so on the field and sends nothing', async (text) => {
    const {fake} = mountDraft();
    await typeIn(text);
    await ready();
    await userEvent.click(draftButton());
    expect(await screen.findByText('Write something first.')).toBeInTheDocument();
    await waitFor(async () => expect(await box()).toHaveFocus());
    expect(fake.posts).toHaveLength(0);
  });

  it('sends the text, shows the wait with the focus on it, and closing the tab asks nothing', async () => {
    const {fake} = mountDraft();
    await typeIn('Do statins help?');
    await ready();
    expect(closingAsks()).toBe(true);
    await userEvent.click(draftButton());
    const wait = await screen.findByText(WAIT);
    expect(wait).toHaveTextContent('Drafting your protocol.');
    await waitFor(() => expect(wait).toHaveFocus());
    expect(fake.posts).toEqual([{text: 'Do statins help?', request_id: expect.any(String), kind: 'ask'}]);
    expect(screen.queryByLabelText('Your question or idea')).toBeNull();
    expect(screen.queryByRole('button', {name: 'Draft my protocol'})).toBeNull();
    expect(startTextOf('p1')).toBe('');
    expect(closingAsks()).toBe(false);
    await userEvent.click(fillButton());
    expect(await screen.findByLabelText('Review question')).toHaveValue('');
  });

  it('waits for the first state read before it can draft', async () => {
    let release = () => {};
    mountDraft({prepare: (fake) => (fake.hold = new Promise<void>((resolve) => (release = resolve)))});
    await typeIn('Do statins help?');
    expect(draftButton()).toBeDisabled();
    expect(fillButton()).toBeEnabled();
    release();
    await ready();
  });

  it('a failed state read says so, offers Check again, and still lets me draft', async () => {
    keepStartText('p1', 'Do statins help?');
    const {fake} = mountDraft({prepare: (f) => (f.failReads = true)});
    expect(await screen.findByText('Could not check for a running draft. Your text is kept.')).toBeInTheDocument();
    expect(draftButton()).toBeEnabled();
    fake.failReads = false;
    await userEvent.click(screen.getByRole('button', {name: 'Check again'}));
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Check again'})).toBeNull());
  });

  it('refuses more than 60,000 characters with the count and keeps every character', async () => {
    mountDraft();
    await typeIn('x'.repeat(60_001));
    expect(await screen.findByText('The draft takes up to 60,000 characters. You have 60,001. Nothing was cut.')).toBeInTheDocument();
    expect(draftButton()).toBeDisabled();
    expect((await box()) as HTMLTextAreaElement).toHaveValue('x'.repeat(60_001));
    expect(startTextOf('p1')).toHaveLength(60_001);
  });

  it('over 4,000 characters, Fill it in myself opens the document and the notice offers the text', async () => {
    mountDraft();
    await typeIn('x'.repeat(4001));
    await userEvent.click(fillButton());
    expect(await screen.findByRole('button', {name: 'Copy it'})).toBeInTheDocument();
    expect(screen.getByLabelText('Review question')).toHaveValue('');
    expect(startTextOf('p1')).toHaveLength(4001);
  });

  it('gives both limits the same count', async () => {
    mountDraft();
    await typeIn(`${'x '.repeat(30_500)}`);
    expect(await screen.findByText('The draft takes up to 60,000 characters. You have 61,000. Nothing was cut.')).toBeInTheDocument();
    expect(screen.getByText('The review question holds 4,000 characters. You have 61,000.')).toBeInTheDocument();
  });

  it('offers the examples only for an empty box, so one click never replaces a pasted text', async () => {
    mountDraft();
    await box();
    expect(screen.getByRole('button', {name: /heart failure/})).toBeInTheDocument();
    await typeIn('My own pasted protocol');
    expect(screen.queryByRole('button', {name: /heart failure/})).toBeNull();
  });

  it('a pasted text over 4,000 can be drafted but not used as the review question', async () => {
    const {fake} = mountDraft();
    await typeIn('x'.repeat(4001));
    await ready();
    expect(screen.getByText('The review question holds 4,000 characters. You have 4,001.')).toBeInTheDocument();
    expect(await box()).not.toHaveAttribute('aria-invalid');
    expect(fillButton()).toBeEnabled();
    await userEvent.click(draftButton());
    await screen.findByText(WAIT);
    expect(fake.posts[0].text).toHaveLength(4001);
  });

  it.each([
    ['MISSING_API_KEY', 'The AI needs a key from an AI company, such as OpenAI or Anthropic, which charges for use.', false, 'Add an AI key', '/settings?tab=integrations'],
    ['ENGINE_RETIRED', 'The AI engine of this project is no longer available.', true, 'Choose an AI engine', '/projects/p1?tab=settings&section=ai-engine'],
  ] as const)('%s: the button gives way to three ways on', async (problem, sentence, isManager, link, target) => {
    role.isManager = isManager;
    mountDraft({state: {engine_problem: problem}});
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Draft my protocol'})).toBeNull();
    expect(screen.getByRole('link')).toHaveAccessibleName(link);
    expect(screen.getByRole('link')).toHaveAttribute('href', target);
    expect(screen.getByRole('button', {name: 'Connect AI agent'})).toBeInTheDocument();
    expect(screen.queryByText('or fill it in yourself.')).toBeNull();
    expect(fillButton()).toBeEnabled();
  });

  it('who cannot choose the engine of the project is told who can, and can go on by hand', async () => {
    mountDraft({state: {engine_problem: 'ENGINE_RETIRED'}});
    expect(await screen.findByText(t('suggest', 'managerChooses'))).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    expect(fillButton()).toBeEnabled();
  });

  it.each([
    ['OWN_ENGINE_RETIRED', 'The AI engine you chose for this project is no longer available.'],
    ['LLM_ENDPOINT_UNAVAILABLE', 'The AI connection you chose for this project cannot be used.'],
  ] as const)('%s: one click goes back to the project\'s engine, and a draft can start', async (problem, sentence) => {
    const {fake} = mountDraft({state: {engine_problem: problem, engine: null}});
    let cleared = 0;
    server.use(
      http.delete('*/api/v1/projects/p1/llm-engine/me', () => {
        cleared += 1;
        fake.state = draftState();
        return HttpResponse.json({ok: true, data: {cleared: true}});
      }),
    );
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: "Use the project's engine"}));
    expect(await screen.findByRole('button', {name: 'Draft my protocol'})).toBeEnabled();
    expect(cleared).toBe(1);
    expect(await box()).toHaveFocus();
  });

  it('a change of engine that fails says so, and can be tried again', async () => {
    mountDraft({state: {engine_problem: 'OWN_ENGINE_RETIRED', engine: null}});
    server.use(http.delete('*/api/v1/projects/p1/llm-engine/me', () => HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 500})));
    await userEvent.click(await screen.findByRole('button', {name: "Use the project's engine"}));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not change the engine. Try again.');
    expect(screen.getByRole('button', {name: "Use the project's engine"})).toBeEnabled();
  });

  it.each([
    [5, 'Drafts run on Claude Sonnet 5.6, paid by prumo: up to 5 a day for each person.'],
    [null, 'Drafts run on Claude Sonnet 5.6.'],
  ])('says what a draft runs on (limit %s)', async (daily_limit, sentence) => {
    mountDraft({state: {engine: {model: 'Claude Sonnet 5.6', daily_limit}}});
    expect(await screen.findByText(sentence)).toBeInTheDocument();
  });

  it('Connect AI agent adds connect=agent and keeps tab, section and protocolTab', async () => {
    mountDraft({state: {engine_problem: 'MISSING_API_KEY'}, path: '/projects/p1?tab=protocol&section=methods&protocolTab=board'});
    await userEvent.click(await screen.findByRole('button', {name: 'Connect AI agent'}));
    const search = new URLSearchParams(screen.getByTestId('where').textContent ?? '');
    expect(Object.fromEntries(search)).toEqual({tab: 'protocol', section: 'methods', protocolTab: 'board', connect: 'agent'});
  });

  it('with an engine too, Connect AI agent is one of the other ways, once', async () => {
    mountDraft();
    await ready();
    await userEvent.click(screen.getByRole('button', {name: 'Connect AI agent'}));
    expect(screen.getByTestId('where')).toHaveTextContent('connect=agent');
  });

  it('an example names its kind, fills the box and gives way to the text', async () => {
    mountDraft();
    await userEvent.click(await screen.findByRole('button', {name: /^Intervention\s*:\s*In adults with chronic low back pain/}));
    expect((await box() as HTMLTextAreaElement).value).toMatch(/^In adults with chronic low back pain/);
    expect(await box()).toHaveFocus();
    expect(screen.queryByRole('button', {name: /^Diagnostic/})).toBeNull();
  });

  it('Connect AI agent leaves no page behind: Back does not open the dialog again', async () => {
    mountDraft({state: {engine_problem: 'MISSING_API_KEY'}});
    await userEvent.click(await screen.findByRole('button', {name: 'Connect AI agent'}));
    expect(screen.getByTestId('where')).toHaveTextContent('connect=agent');
    expect(screen.getByTestId('navigation')).toHaveTextContent('REPLACE');
  });

  it.each([
    ['429', {status: 429}, 'Too many requests. Wait a minute and try again.'],
    ['503', {status: 503}, 'Could not start the draft. Your text is kept.'],
    ['offline', 'offline', 'Could not start the draft. Your text is kept.'],
  ] as const)('%s keeps the text and says why', async (_name, answer, sentence) => {
    mountDraft({prepare: (f) => (f.post = answer)});
    await typeIn('Do statins help?');
    await ready();
    await userEvent.click(draftButton());
    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(await box()).toHaveValue('Do statins help?');
    expect(startTextOf('p1')).toBe('Do statins help?');
  });

  it('a refusal that comes after the document was opened is still said', async () => {
    let refuse = () => undefined as void;
    const wait = new Promise<void>((resolve) => (refuse = resolve));
    mountDraft();
    await typeIn('Do statins help?');
    await ready();
    server.use(
      http.post('*/api/v1/projects/p1/protocol/draft', async () => {
        await wait;
        return HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 429});
      }),
    );
    await userEvent.click(draftButton());
    await userEvent.click(fillButton());
    expect(await screen.findByLabelText('Title')).toBeInTheDocument();
    expect(toast.error).not.toHaveBeenCalled();
    refuse();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Too many requests. Wait a minute and try again.'));
  });

  it('a 409 because a colleague just started: reads the state, says who, keeps my text', async () => {
    const {fake} = mountDraft({prepare: (f) => (f.post = {status: 409, code: 'PROTOCOL_DRAFT_ACTIVE'})});
    await typeIn('Do statins help?');
    await ready();
    fake.onPost = () => (fake.state = draftState({draft: aDraft({mine: false, author_name: 'Bia Lima'})}));
    await userEvent.click(draftButton());
    expect(await screen.findByText(/Bia Lima started a draft./)).toHaveTextContent(WAIT);
    expect(screen.getByText('Your text is kept.')).toBeInTheDocument();
    expect(startTextOf('p1')).toBe('Do statins help?');
  });
});

describe('the start box: today\'s drafts are used', () => {
  // Shown in the reader's own time, to the next full minute.
  const until = new Date(2026, 11, 23, 14, 4, 30).toISOString();
  const SENTENCE = "You have used today's AI drafts. You can start another one after Dec 23, 2:05 PM. A key of your own for your project's AI engine, or for Claude, has no limit.";
  const limited = {engine_problem: 'PROTOCOL_DRAFT_LIMIT', limit_until: until} as const;

  it('says when the next one is free, and offers the other ways on', async () => {
    keepStartText('p1', 'Do statins help?');
    mountDraft({state: limited});
    expect(await screen.findByText(SENTENCE)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Draft my protocol'})).toBeNull();
    expect(screen.getByRole('link', {name: 'Add an AI key'})).toHaveAttribute('href', '/settings?tab=integrations');
    expect(screen.getByRole('button', {name: 'Connect AI agent'})).toBeInTheDocument();
    expect(fillButton()).toBeEnabled();
    expect(await box()).toHaveValue('Do statins help?');
  });

  it('a start refused with it shows it once and keeps the text', async () => {
    const {fake} = mountDraft({prepare: (f) => (f.post = {status: 429, code: 'PROTOCOL_DRAFT_LIMIT'})});
    await typeIn('Do statins help?');
    await ready();
    fake.onPost = () => (fake.state = draftState(limited));
    await userEvent.click(draftButton());
    expect(await screen.findAllByText(SENTENCE)).toHaveLength(1);
    // The button that held the focus is gone: the sentence takes it, and a screen reader says it.
    await waitFor(() => expect(screen.getByText(SENTENCE)).toHaveFocus());
    expect(screen.getByText(SENTENCE)).toHaveAttribute('role', 'status');
    expect(screen.queryByText('Too many requests. Wait a minute and try again.')).toBeNull();
    expect(await box()).toHaveValue('Do statins help?');
    expect(startTextOf('p1')).toBe('Do statins help?');
  });

  it('a refusal takes no focus from somebody who went on typing', async () => {
    const {fake} = mountDraft({prepare: (f) => (f.post = {status: 429, code: 'PROTOCOL_DRAFT_LIMIT'})});
    await typeIn('Do statins help?');
    await ready();
    const text = await box();
    fake.onPost = () => {
      fake.state = draftState(limited);
      text.focus();
    };
    await userEvent.click(draftButton());
    await screen.findByText(SENTENCE);
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(text).toHaveFocus();
  });

  it('opening the page at the limit moves no focus', async () => {
    mountDraft({state: limited});
    await screen.findByText(SENTENCE);
    expect(document.body).toHaveFocus();
  });

  it('after a refusal the sentence goes when the next one is free', async () => {
    const {fake, reread} = mountDraft({prepare: (f) => (f.post = {status: 429, code: 'PROTOCOL_DRAFT_LIMIT'})});
    await typeIn('Do statins help?');
    await ready();
    fake.onPost = () => (fake.state = draftState(limited));
    await userEvent.click(draftButton());
    await screen.findByText(SENTENCE);
    fake.state = draftState();
    await act(() => reread());
    await waitFor(() => expect(screen.queryByText(SENTENCE)).toBeNull());
    expect(draftButton()).toBeEnabled();
  });

  it('refused, and the state cannot be read: the draft did not start, the text stays', async () => {
    const {fake} = mountDraft({prepare: (f) => (f.post = {status: 429, code: 'PROTOCOL_DRAFT_LIMIT'})});
    await typeIn('Do statins help?');
    await ready();
    fake.failReads = true;
    await userEvent.click(draftButton());
    expect(await screen.findByText('Could not start the draft. Your text is kept.')).toBeInTheDocument();
    expect(startTextOf('p1')).toBe('Do statins help?');
  });

  it('a draft that failed is still said, without offering to start over', async () => {
    mountDraft({state: {...limited, draft: aDraft({status: 'failed', error_code: 'TIMEOUT', input_text: 'Do statins help?'})}});
    expect(await screen.findByText('The AI took too long. Your text is kept.')).toBeInTheDocument();
    expect(screen.getByText(SENTENCE)).toBeInTheDocument();
  });

  it('asks again once the time has come, without a reload', async () => {
    const inAnHour = new Date(Date.now() + HOUR).toISOString();
    await onAMovableClock(async (pass) => {
      const {fake} = mountDraft({state: {...limited, limit_until: inAnHour}});
      await screen.findByText(/^You have used today's AI drafts./);
      fake.state = draftState();
      await pass(HOUR + 1000);
      await waitFor(() => expect(draftButton()).toBeInTheDocument());
    });
  });
});

describe('the start box: a draft that gave nothing', () => {
  const ERROR_SENTENCES = [
    ['MISSING_API_KEY', 'The AI needs a key from an AI company, such as OpenAI or Anthropic, which charges for use.'],
    ['ENGINE_RETIRED', 'The AI engine of this project is no longer available.'],
    ['LLM_ENDPOINT_UNAVAILABLE', 'The AI connection you chose for this project cannot be used.'],
    ['TIMEOUT', 'The AI took too long.'],
    ['STOPPED', 'The draft stopped before it finished.'],
    ['ACCESS_LOST', 'You were no longer a manager when the draft ended.'],
    ['INVALID_OUTPUT', 'The AI could not draft this text.'],
    ['DRAFT_FAILED', 'The AI could not draft this text.'],
  ] as const;
  const failed = (code: (typeof ERROR_SENTENCES)[number][0], input_text = 'Do statins help?') =>
    aDraft({status: 'failed', error_code: code, input_text});

  it.each(ERROR_SENTENCES)('failed with %s says "%s"', async (code, sentence) => {
    mountDraft({state: {draft: failed(code)}});
    expect(await screen.findByText(`${sentence} ${KEEPS}`)).toBeInTheDocument();
    expect(await box()).toHaveValue('Do statins help?');
  });

  it('starting over after a failure sends the same text again', async () => {
    const {fake} = mountDraft({state: {draft: failed('TIMEOUT')}});
    await waitFor(async () => expect(await box()).toHaveValue('Do statins help?'));
    await userEvent.click(draftButton());
    await screen.findByText(WAIT);
    expect(fake.posts).toEqual([{text: 'Do statins help?', request_id: expect.any(String), kind: 'ask'}]);
  });

  it('a failed draft brings the text back after a reload', async () => {
    mountDraft({state: {draft: aDraft({mine: false, status: 'failed', error_code: 'TIMEOUT'}), kept: failed('STOPPED')}});
    expect(await screen.findByText(`The draft stopped before it finished. ${KEEPS}`)).toBeInTheDocument();
    expect(await box()).toHaveValue('Do statins help?');
    expect(closingAsks()).toBe(true);
  });

  it('does not say I can start over while there is no engine', async () => {
    mountDraft({state: {engine_problem: 'MISSING_API_KEY', draft: failed('TIMEOUT')}});
    expect(await screen.findByText('The AI took too long. Your text is kept.')).toBeInTheDocument();
  });

  it('a text I cleared does not come back, and nothing says it is kept', async () => {
    const {reread} = mountDraft({state: {draft: failed('TIMEOUT')}});
    await waitFor(async () => expect(await box()).toHaveValue('Do statins help?'));
    await typeIn('');
    await act(() => reread());
    expect(await box()).toHaveValue('');
    expect(screen.queryByText(`The AI took too long. ${KEEPS}`)).toBeNull();
  });

  it('nothing to fill says so and keeps the text', async () => {
    mountDraft({state: {draft: aDraft({status: 'nothing', input_text: 'Hm'})}});
    expect(await screen.findByText('The AI found nothing it could fill. Add some detail, or fill it in yourself.')).toBeInTheDocument();
    expect(await box()).toHaveValue('Hm');
  });
});
