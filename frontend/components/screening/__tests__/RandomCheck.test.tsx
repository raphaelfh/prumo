/** The random check on the real tab: Setup, the page, the record screen and the result. */
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1', user: {id: 'u1'}})}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({useProjectMembers: () => ({data: []})}));
vi.mock('@/hooks/useProjectMemberRole', async () => (await import('@/test/helpers/memberRole')).memberRoleMock);
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));

import {config, MANAGER, row} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningAiCheckRead} from '@/services/screeningAiService';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {checkRead, refused, serveAi} from '@/test/helpers/screeningAi';
import {address, backend, button, FULL_TEXT, open, press, SCREENS, setupButton, setupPanel} from '@/test/helpers/screeningTab';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
beforeEach(() => {
  localStorage.clear();
  clearAnswerQueues();
});

const LIST = 'screeningTab=title_abstract';
const RESULT = {
  answered: 187, kept: 10, dropped: 1, shown_percent: 40, placed_before: 0, seen_before: 0, at: '2026-12-28T10:00:00Z',
};
const FINISHED = checkRead({state: 'result', ended_how: 'finished', kept: 10, answered: 187, result: RESULT});
const NONE = checkRead({state: 'none', check_id: null, number: null, can_start: true, pool: 1664});

const chosen = (over: Partial<ScreeningConfigRead> = {}, checking: boolean | null = true) =>
  config({
    title_abstract_decides: 'one_person',
    ...FULL_TEXT,
    ...over,
    ai: {title_abstract: {match: true, shows: 'after', ...(checking === null ? {} : {checking})}},
  } as Partial<ScreeningConfigRead>);

/** The two servers as one: a write of the check changes the setup too. */
function serve(cfg: ScreeningConfigRead, check: ScreeningAiCheckRead) {
  const ai = serveAi();
  const state = backend(cfg);
  ai.check = check;
  const follow = (checking: boolean) => {
    state.config = {...state.config, ai: {...state.config.ai!, title_abstract: {...state.config.ai!.title_abstract, checking}}};
  };
  return {ai, state, follow};
}
const user = userEvent.setup();
const openSetup = async () => {
  await user.click(setupButton());
  return within(await setupPanel());
};

describe('while a check is open', () => {
  it('nothing the AI found is asked for or shown, and the keys for it do nothing', async () => {
    const {ai} = serve(chosen(MANAGER), checkRead({kept: 6, answered: 112, next: ['a1']}));
    open(LIST);
    await SCREENS.list();
    expect(await screen.findByText('Random check: 6 of 10 kept, 112 answered.')).toBeInTheDocument();
    press('l');
    expect(screen.queryByRole('complementary', {name: 'Setup'})).toBeNull();
    expect(screen.queryByText(/AI match/)).toBeNull();
    expect(new Set(ai.asked)).toEqual(new Set(['check']));

    const setup = await openSetup();
    expect(await setup.findByText(/^Until it ends the AI match is hidden/)).toBeInTheDocument();
    expect(setup.queryByRole('radio')).toBeNull();
    expect(setup.queryByRole('heading', {name: 'AI match'})).toBeNull();
    expect(setup.getByText('AI also reads every record')).toBeInTheDocument();
    expect(new Set(ai.asked)).toEqual(new Set(['check']));
  });

  it('beside a record too: no Show now and no findings', async () => {
    const {ai} = serve(chosen(), checkRead({kept: 6, next: ['a1']}));
    open(`${LIST}&read=1`);
    await SCREENS.queue();
    expect(await screen.findByText('Random check: 6 of 10 kept')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /Show now/})).toBeNull();
    press('r');
    expect([...ai.askedFindings, ...ai.askedResults]).toEqual([]);
    expect(new Set(ai.asked)).toEqual(new Set(['check']));
  });

  it('the list goes by the draw', async () => {
    const {state} = serve(chosen(), checkRead({next: ['b3', 'b1', 'b2']}));
    state.title = ['b1', 'b2', 'b3'].map((id, at) => row({article_id: id, assignment_id: id, queue_rank: at, title: id}));
    open(LIST);
    await screen.findByRole('checkbox', {name: 'Select b3'});
    expect(screen.getAllByRole('checkbox', {name: /^Select b/}).map((box) => box.getAttribute('aria-label'))).toEqual([
      'Select b3', 'Select b1', 'Select b2',
    ]);
  });

  it('opens the record that was passed', async () => {
    serve(chosen(), checkRead({kept: 6, answered: 112, waiting_for_me: ['a1'], next: ['a1']}));
    open(LIST);
    await SCREENS.list();
    expect(await screen.findByText(/The check waits for 1 record you have not answered\.$/)).toBeInTheDocument();
    await user.click(button('Open it'));
    await SCREENS.queue();
    expect(address()).toContain('article=art1');
  });

  it('says that it could not be read, and the list stays usable', async () => {
    serve(chosen(), checkRead({next: ['a1']}));
    let isDown = true;
    server.use(
      http.get('*/api/v1/projects/:projectId/screening/ai/check', () =>
        isDown
          ? HttpResponse.json({ok: false, error: {code: 'SCREENING_NOT_CONFIGURED', message: 'x'}}, {status: 409})
          : HttpResponse.json({ok: true, data: checkRead({kept: 6, next: ['a1']})}),
      ),
    );
    open(LIST);
    await SCREENS.list();
    expect(await screen.findByText('Could not load the random check.')).toBeInTheDocument();
    isDown = false;
    await user.click(button('Retry'));
    expect(await screen.findByText(/6 of 10 kept/)).toBeInTheDocument();
  });
});

describe('the start', () => {
  it('says what cannot be undone, and then the page takes the focus', async () => {
    const {ai, follow} = serve(chosen(MANAGER, false), NONE);
    ai.afterWrite.start = checkRead({pool: 1664, next: ['a1']});
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await user.click(await setup.findByText('Check the AI on random records'));
    expect(setup.getByText(/You get one check of these 1,664 records with these criteria and this model/)).toBeInTheDocument();
    expect(setup.getByText(/who decides cannot be changed\.$/)).toBeInTheDocument();
    follow(true);
    await user.click(setup.getByRole('button', {name: 'Start the check'}));
    expect(await screen.findByText('Random check: 0 of 10 kept, 0 answered.')).toBeInTheDocument();
    expect(ai.writes).toEqual([{phase: 'title_abstract', action: 'start'}]);
    await waitFor(() => expect(screen.getByRole('heading', {name: '1 left'})).toHaveFocus());
  });

  it('without the texts counted no number stands there', async () => {
    serve(chosen(MANAGER, false), {...NONE, can_start: false, why_not: 'no_full_text', pool: null});
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await user.click(await setup.findByText('Check the AI on random records'));
    expect(setup.getByText('Add a full-text step first.')).toBeInTheDocument();
    expect(setup.queryByRole('button', {name: 'Start the check'})).toBeNull();
    expect(setup.queryByText(/these \d* ?records/)).toBeNull();
  });

  it('refused, it says why', async () => {
    const {ai} = serve(chosen(MANAGER, false), NONE);
    ai.refuseWrite = () => refused('SCREENING_AI_CHECK_NOT_READY', {why: 'not_read'});
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await user.click(await setup.findByText('Check the AI on random records'));
    await user.click(setup.getByRole('button', {name: 'Start the check'}));
    expect(await setup.findByText('Wait until the AI has read all records.')).toBeInTheDocument();
  });

  it.each([
    ['who cannot manage', chosen({}, false), 1],
    ['an older server', chosen(MANAGER, null), 0],
  ])('is not offered to %s', async (_name, cfg, asked) => {
    const {ai} = serve(cfg, {...NONE, can_start: null, pool: null});
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await setup.findByRole('heading', {name: 'AI match'});
    await waitFor(() => expect(ai.asked.filter((name) => name === 'check')).toHaveLength(asked));
    expect(setup.queryByText('Check the AI on random records')).toBeNull();
    expect(setup.queryByRole('heading', {name: 'Random check'})).toBeNull();
  });
});

describe('the end', () => {
  it('a manager ends it at ten kept, reads the result, and the AI match is asked for again', async () => {
    const {ai, follow} = serve(chosen(MANAGER), checkRead({state: 'ready', kept: 10, answered: 187}));
    ai.afterWrite.finish = FINISHED;
    ai.missed = [{assignment_id: 'a9', title: 'A lost trial', criterion: 'Animal study', quote: 'in rats'}];
    open(LIST);
    await SCREENS.list();
    await screen.findByText('Random check: 10 kept.');
    follow(false);
    await user.click(button('See the result'));
    const heading = await screen.findByRole('heading', {name: 'Result of the random check'});
    expect(heading).toHaveFocus();
    expect(ai.writes).toEqual([{phase: 'title_abstract', action: 'finish', check_id: 'c1'}]);
    expect(screen.getByText(/^You kept 10 of 187\. The AI would have dropped 1 of them\./)).toBeInTheDocument();
    expect(await screen.findByText('A lost trial')).toBeInTheDocument();
    expect(ai.asked.filter((name) => name === 'missed')).toHaveLength(1);
    await user.click(button(/^Back/));
    await SCREENS.list();
    expect(address()).toBe('?tab=screening&screeningTab=title_abstract');
    await waitFor(() => expect(ai.asked).toContain('progress'));
  });

  it('who cannot review is not sent the records, and a clean result has none', async () => {
    const {ai} = serve(chosen({can_review: false}, false), FINISHED);
    const {unmount} = open('screeningTab=ai_check');
    await screen.findByText(/^You kept 10 of 187/);
    expect(ai.asked).not.toContain('missed');
    unmount();
    clearAnswerQueues();
    const clean = serve(chosen({}, false), {...FINISHED, result: {...RESULT, dropped: 0, shown_percent: 26}});
    open('screeningTab=ai_check');
    await screen.findByText(/dropped none of them/);
    expect(clean.ai.asked).not.toContain('missed');
  });

  it('a reviewer reads who can see the result, has no button, and reads it once it is there', async () => {
    const {ai} = serve(chosen(), checkRead({state: 'ready', kept: 10}));
    const {unmount} = open(LIST);
    await SCREENS.list();
    expect(await screen.findByText('Random check: 10 kept. A manager can see the result.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'See the result'})).toBeNull();
    unmount();
    clearAnswerQueues();
    const after = serve(chosen({}, false), FINISHED);
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await user.click(await setup.findByRole('button', {name: 'See the result'}));
    await screen.findByText(/^You kept 10 of 187/);
    expect(after.ai.writes).toEqual([]);
    expect(ai.writes).toEqual([]);
  });

  it('given up by somebody else meanwhile, it leads to the page that says so', async () => {
    const {ai, follow} = serve(chosen(MANAGER), checkRead({state: 'ready', kept: 10, answered: 187}));
    open(LIST);
    await SCREENS.list();
    await screen.findByText('Random check: 10 kept.');
    ai.refuseWrite = () => {
      ai.check = checkRead({state: 'closed', ended_how: 'given_up'});
      follow(false);
      return refused('SCREENING_AI_CHECK_NOT_READY', {why: 'ended'});
    };
    await user.click(button('See the result'));
    expect(await screen.findByText('The last check was given up, so there is no result.')).toBeInTheDocument();
  });

  it('giving up says that it is final, and leads back to the page', async () => {
    const {ai, follow} = serve(chosen(MANAGER), checkRead({state: 'paused', pool: 1664}));
    ai.afterWrite.give_up = checkRead({state: 'closed', ended_how: 'given_up', can_start: false, why_not: 'too_few', pool: 0});
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    expect(await screen.findByText(/Put the earlier ones back to go on, or give it up and start a new one\.$/)).toBeInTheDocument();
    await user.click(setup.getByRole('button', {name: 'Give up the check'}));
    const dialog = within(await screen.findByRole('dialog'));
    expect(
      dialog.getByText('These 1,664 records cannot be used for another check with the same criteria and model.'),
    ).toBeInTheDocument();
    expect(ai.writes).toEqual([]);
    follow(false);
    await user.click(dialog.getByRole('button', {name: 'Give up the check'}));
    await waitFor(() => expect(ai.writes).toEqual([{phase: 'title_abstract', action: 'give_up', check_id: 'c1'}]));
    await waitFor(() => expect(screen.getByRole('heading', {name: '1 left'})).toHaveFocus());
    expect(screen.queryByText(/^Random check:/)).toBeNull();
  });
});
