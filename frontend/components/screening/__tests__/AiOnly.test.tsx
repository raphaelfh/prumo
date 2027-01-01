/** Letting the AI decide alone, on the real tab: the acceptance, how far it is, who decides, and taking it back. */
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
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));

import {config, MANAGER} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningAiAcceptance, ScreeningAiCheckRead} from '@/services/screeningAiService';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {checkRead, decisionsRead, refused, serveAi} from '@/test/helpers/screeningAi';
import {backend, FULL_TEXT, open, POLICY_URL, SCREENS, setupButton, setupPanel} from '@/test/helpers/screeningTab';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
beforeEach(() => {
  localStorage.clear();
  clearAnswerQueues();
});

const LIST = 'screeningTab=title_abstract';
const PAGE = 'screeningTab=ai_check';
const WARNING = /^AI only is not accepted for a review presented as systematic\./;
const SURE = 'I understand that nobody will read the articles the AI excludes.';
const AT = '2026-12-28T10:00:00Z';
const ACCEPTANCE: ScreeningAiAcceptance = {
  can_accept: true, why_not: null, exclude: 1204, include: 131, person: 142, not_covered: 240, stop_waiting: 0, affected: 0,
};
const EARLIER = {
  check_id: 'c0', number: 1, started_at: AT, ended_at: AT, ended_how: 'given_up', drawn: 900, answered: 50, kept: 4, dropped: null, shown_percent: null,
} as const;
const FOUND = checkRead({
  state: 'result', ended_how: 'finished', number: 2, kept: 10, answered: 187, earlier: [EARLIER],
  result: {answered: 187, kept: 10, dropped: 1, shown_percent: 40, placed_before: 0, seen_before: 0, at: AT},
});
const OPEN_TO_IT = {...FOUND, acceptance: ACCEPTANCE};
const BY = {by: 'Ana Silva', at: AT, stopped_at: null};
const ACCEPTED: ScreeningAiCheckRead = {...FOUND, accepted: BY, in_force: BY};

const chosen = (decides: 'one_person' | 'two_people' | 'ai_only', over: Partial<ScreeningConfigRead> = {}) =>
  config({
    title_abstract_decides: decides,
    ...FULL_TEXT,
    ...over,
    ai: {title_abstract: {match: true, shows: 'after', checking: false, accepted: true}},
  } as Partial<ScreeningConfigRead>);

function serve(cfg: ScreeningConfigRead, check: ScreeningAiCheckRead) {
  const ai = serveAi();
  const state = backend(cfg);
  ai.check = check;
  ai.missed = [{assignment_id: 'a9', title: 'A lost trial', criterion: 'Animal study', quote: 'in rats'}];
  const decide = (decides: 'one_person' | 'ai_only') => {
    state.config = {...state.config, title_abstract_decides: decides};
  };
  return {ai, state, decide};
}
const user = userEvent.setup();
const letIt = () => screen.findByRole('button', {name: 'Let the AI decide'});
const openSetup = async () => {
  await user.click(setupButton());
  return within(await setupPanel());
};

describe('the acceptance', () => {
  it('stands after the warning, the result, the lost records and the earlier checks, with the button last', async () => {
    serve(chosen('one_person', MANAGER), OPEN_TO_IT);
    open(PAGE);
    const inOrder = [
      await screen.findByText(WARNING),
      screen.getByText(/^You kept 10 of 187/),
      await screen.findByText('A lost trial'),
      screen.getByText(/^Check 1, .+: no result, 4 of 50 kept\.$/),
      screen.getByText(/^The AI will exclude 1,204 articles, and nobody will read them\./),
      screen.getByText('240 articles were not in the check: you answer them.'),
      screen.getByText(/^Your name, this result and the date go to Methods\./),
      screen.getByRole('checkbox', {name: SURE}),
      await letIt(),
    ];
    inOrder.slice(1).forEach((node, at) =>
      expect(inOrder[at].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy(),
    );
  });

  it('takes two presses: the button alone sends nothing and leads to what must be read', async () => {
    const {ai, decide} = serve(chosen('one_person', MANAGER), OPEN_TO_IT);
    ai.afterWrite.accept = ACCEPTED;
    ai.decisions = decisionsRead({to_go: 1077, excluded: 0, kept: 0, left_to_people: 0});
    open(PAGE);
    await user.click(await letIt());
    expect(ai.writes).toEqual([]);
    const sure = screen.getByRole('checkbox', {name: SURE});
    expect(sure).toHaveFocus();
    expect(sure).not.toBeChecked();
    await user.click(sure);
    decide('ai_only');
    await user.click(await letIt());
    await waitFor(() =>
      expect(ai.writes).toEqual([
        {check_id: 'c1', expected: {dropped: 1, exclude: 1204, include: 131, person: 142, affected: 0}},
      ]),
    );
    await waitFor(() => expect(screen.getByRole('heading', {name: 'AI only'})).toHaveFocus());
    expect(screen.getByText('Ana Silva let the AI decide on Dec 28, 2026.')).toBeInTheDocument();
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    expect(await screen.findByText('The AI is deciding. 1,077 articles to go.')).toBeInTheDocument();
    expect(screen.getByText('The AI is deciding.').closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('button', {name: 'Let the AI decide'})).toBeNull();
  });

  it('with other figures now, nothing is decided: the new ones show, and must be read again', async () => {
    const {ai} = serve(chosen('one_person', MANAGER), OPEN_TO_IT);
    open(PAGE);
    await letIt();
    await user.click(screen.getByRole('checkbox', {name: SURE}));
    ai.refuseWrite = () => {
      ai.check = {...OPEN_TO_IT, acceptance: {...ACCEPTANCE, exclude: 1203}};
      return refused('SCREENING_AI_CHECK_CHANGED');
    };
    await user.click(await letIt());
    expect(await screen.findByText(/^The AI will exclude 1,203 articles/)).toBeInTheDocument();
    expect(screen.getByText('The figures changed. Look at the new ones and try again.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', {name: SURE})).not.toBeChecked();
    await user.click(await letIt());
    expect(ai.writes).toHaveLength(1);
  });

  it('the end is said though the AI was done before the page asked, and once', async () => {
    const {ai, decide} = serve(chosen('one_person', MANAGER), OPEN_TO_IT);
    ai.afterWrite.accept = ACCEPTED;
    ai.decisions = decisionsRead();
    open(PAGE);
    await letIt();
    await user.click(screen.getByRole('checkbox', {name: SURE}));
    decide('ai_only');
    await user.click(await letIt());
    const end = 'The AI excluded 1,204 articles that nobody has read, kept 131 articles for full text and left 142 articles to you.';
    // On the page, and in the live region.
    await waitFor(() => expect(screen.getAllByText(end)).toHaveLength(2));
    expect(screen.getAllByText(end).filter((node) => node.closest('[role="status"]'))).toHaveLength(1);
  });

  it('that is not possible now says why, and has no button', async () => {
    serve(chosen('one_person', MANAGER), {...FOUND, acceptance: {can_accept: false, why_not: 'criteria_changed'}});
    open(PAGE);
    expect(await screen.findByText(/^The criteria or the AI model changed since this check\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Let the AI decide'})).toBeNull();
    expect(screen.queryByText(WARNING)).toBeNull();
  });

  it('with few articles left says that people answer them', async () => {
    serve(chosen('one_person', MANAGER), {...FOUND, acceptance: {can_accept: false, why_not: 'few_left'}});
    open(PAGE);
    expect(await screen.findByText('Fewer than 10 articles of this check are left. You answer them.')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Let the AI decide'})).toBeNull();
  });

  it('is not offered to who cannot manage, who reads who let it decide', async () => {
    const {ai} = serve(chosen('one_person'), FOUND);
    const {unmount} = open(PAGE);
    await screen.findByText(/^You kept 10 of 187/);
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    unmount();
    clearAnswerQueues();
    const after = serve(chosen('ai_only'), ACCEPTED);
    open(PAGE);
    expect(await screen.findByText('Ana Silva let the AI decide on Dec 28, 2026.')).toBeInTheDocument();
    expect([...ai.asked, ...after.ai.asked]).not.toContain('decisions');
  });
});

describe('how far the AI is', () => {
  it('stands over the list while something is to go, and the end is said once', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    try {
      const {ai, state} = serve(chosen('ai_only', MANAGER), ACCEPTED);
      ai.decisions = decisionsRead({to_go: 1077});
      open(LIST);
      expect(await screen.findByText('The AI is deciding. 1,077 articles to go.')).toBeInTheDocument();
      const reads = state.recordReads.length;
      ai.decisions = decisionsRead();
      await vi.advanceTimersByTimeAsync(5100);
      const end = /^The AI excluded 1,204 articles that nobody has read/;
      await waitFor(() => expect(screen.getAllByText(end)).toHaveLength(1));
      expect(screen.getByText(end).closest('[role="status"]')).not.toBeNull();
      expect(screen.queryByText(/articles to go/)).toBeNull();
      await waitFor(() => expect(state.recordReads.length).toBeGreaterThan(reads));
    } finally {
      vi.useRealTimers();
    }
  });

  it('that was done before is on the page of the result, and is not said', async () => {
    const {ai} = serve(chosen('ai_only', MANAGER), ACCEPTED);
    ai.decisions = decisionsRead();
    open(PAGE);
    const end = await screen.findByText(/^The AI excluded 1,204 articles that nobody has read/);
    expect(end.closest('[role="status"]')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getAllByText(/^The AI excluded 1,204 articles that nobody has read/)).toHaveLength(1);
  });

  it('is gone from the page of the result once it was stopped, and nothing is offered there', async () => {
    const stopped = {...ACCEPTED, accepted: {...ACCEPTED.accepted!, stopped_at: AT}, acceptance: ACCEPTANCE};
    const {ai} = serve(chosen('one_person', MANAGER), stopped);
    ai.decisions = decisionsRead({excluded: 0, kept: 0});
    open(PAGE);
    expect(await screen.findByText('Ana Silva let the AI decide on Dec 28, 2026.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ai.asked).not.toContain('decisions');
    expect(screen.queryByText(WARNING)).toBeNull();
    expect(screen.queryByRole('checkbox', {name: SURE})).toBeNull();
  });

  it('offers to go on only when it stalled', async () => {
    const {ai} = serve(chosen('ai_only', MANAGER), ACCEPTED);
    ai.decisions = decisionsRead({to_go: 1077, stalled: true});
    ai.afterDecisions.continue = decisionsRead({to_go: 1077, stalled: true});
    open(LIST);
    await user.click(await screen.findByRole('button', {name: 'Continue deciding'}));
    expect(await screen.findByText('The AI is deciding. 1,077 articles to go.')).toBeInTheDocument();
    expect(ai.writes).toEqual([{action: 'continue'}]);
    expect(screen.queryByRole('button', {name: 'Continue deciding'})).toBeNull();
  });

  it('is nothing the page asks for or says where people decide, or to who cannot manage', async () => {
    const people = serve(chosen('one_person', MANAGER), FOUND);
    const {unmount} = open(LIST);
    await SCREENS.list();
    await waitFor(() => expect(people.ai.asked).toContain('progress'));
    unmount();
    clearAnswerQueues();
    const member = serve(chosen('ai_only'), ACCEPTED);
    open(LIST);
    await SCREENS.list();
    await waitFor(() => expect(member.ai.asked).toContain('progress'));
    expect([...people.ai.asked, ...member.ai.asked]).not.toContain('decisions');
  });
});

/** The stored choice, as the policy read has it. */
const storedPolicy = (decides: string) => {
  const saves: unknown[] = [];
  const of = (now: string) => ({
    title_abstract: {id: `ta-${now}`, decides: now, ai_match: true, match_shows: 'after', line: null},
    full_text: {id: 'ft-1', decides: 'one_person', ai_match: false, match_shows: 'after', line: null},
    reviewer_capable: 2,
    can_remove_full_text: false,
    ai_needs_full_text: true,
  });
  let read = of(decides);
  server.use(
    http.get(POLICY_URL, () => HttpResponse.json({ok: true, data: read})),
    http.put(POLICY_URL, async ({request}) => {
      const body = (await request.json()) as {title_abstract: string};
      saves.push(body);
      read = of(body.title_abstract);
      return HttpResponse.json({ok: true, data: read});
    }),
  );
  return saves;
};

const titleRadio = async (setup: ReturnType<typeof within>, name: string) =>
  within(await setup.findByRole('radiogroup', {name: 'Who decides: title and abstract'})).getByRole('radio', {name});

describe('who decides', () => {
  it('before an acceptance AI only is no choice there', async () => {
    serve(chosen('one_person', MANAGER), OPEN_TO_IT);
    storedPolicy('one_person');
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await setup.findByRole('radio', {name: 'One person, AI first'});
    expect(setup.queryByRole('radio', {name: 'AI only'})).toBeNull();
    expect(setup.getByRole('button', {name: 'See the result'})).toBeInTheDocument();
  });

  it('once stored it is the selected one, with the warning, the name and the date, and no tick', async () => {
    serve(chosen('ai_only', MANAGER), ACCEPTED);
    storedPolicy('ai_only');
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    expect(await setup.findByRole('radio', {name: 'AI only'})).toBeChecked();
    expect(setup.getByText('Not accepted for a review presented as systematic.')).toBeInTheDocument();
    expect(await setup.findByText('Ana Silva let the AI decide on Dec 28, 2026.')).toBeInTheDocument();
    expect(setup.queryByRole('checkbox', {name: 'AI also reads every article'})).toBeNull();
    expect(setup.getByText('People read there what the AI keeps, so the step stays')).toBeInTheDocument();
  });

  it('people can be chosen again, after the sentence that the AI stops for good', async () => {
    serve(chosen('ai_only', MANAGER), ACCEPTED);
    const saves = storedPolicy('ai_only');
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await user.click(await titleRadio(setup, 'One person decides'));
    expect(
      setup.getByText('The AI stops deciding. What it decided stays until you take it back. To let it decide again you need a new check.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(setup.getByRole('button', {name: 'Save'})).toHaveAttribute('aria-disabled', 'false'));
    await user.click(setup.getByRole('button', {name: 'Save'}));
    await waitFor(() => expect(saves).toHaveLength(1));
    expect(saves[0]).toMatchObject({title_abstract: 'one_person'});
    expect(saves[0]).not.toHaveProperty('title_abstract_ai');
    await waitFor(() => expect(setup.queryByRole('radio', {name: 'AI only'})).toBeNull());
  });

  it('after people were chosen, says that the AI holds the step and not that full text has answers', async () => {
    serve(chosen('one_person', MANAGER), FOUND);
    storedPolicy('one_person');
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    expect(await setup.findByText('People read there what the AI keeps, so the step stays')).toBeInTheDocument();
    expect(setup.queryByText('Full text already has answers, so the step stays')).toBeNull();
  });

  it('back on AI only after the tick was taken off, nothing is left to save', async () => {
    serve(chosen('ai_only', MANAGER), ACCEPTED);
    storedPolicy('ai_only');
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await user.click(await titleRadio(setup, 'One person decides'));
    await user.click(await setup.findByRole('checkbox', {name: 'AI also reads every article'}));
    await user.click(setup.getByRole('radio', {name: 'AI only'}));
    expect(setup.getByRole('button', {name: 'Save'})).toHaveAttribute('aria-disabled', 'true');
  });

  it('the name stays while the AI decides, also after a later check that nobody accepted', async () => {
    serve(chosen('ai_only', MANAGER), checkRead({state: 'closed', check_id: 'c2', ended_how: 'given_up', in_force: BY}));
    storedPolicy('ai_only');
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    expect(await setup.findByText('Ana Silva let the AI decide on Dec 28, 2026.')).toBeInTheDocument();
  });

  it('who cannot manage reads it too', async () => {
    serve(chosen('ai_only'), ACCEPTED);
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    expect(await setup.findByText('AI only')).toBeInTheDocument();
    expect(setup.getByText('Not accepted for a review presented as systematic.')).toBeInTheDocument();
    expect(await setup.findByText('Ana Silva let the AI decide on Dec 28, 2026.')).toBeInTheDocument();
    expect(setup.queryByText('AI also reads every article')).toBeNull();
    expect(setup.queryByRole('button', {name: /^Take back/})).toBeNull();
  });
});

describe('taking it back', () => {
  const TAKE = "Take back the AI's decisions";
  it('says its three numbers first, and leads back to the page', async () => {
    const {ai, decide} = serve(chosen('ai_only', MANAGER), ACCEPTED);
    storedPolicy('ai_only');
    ai.decisions = decisionsRead();
    ai.afterDecisions.take_back = decisionsRead({excluded: 0, kept: 0, take_back: {returned: 0, answered: 0, read_at_full_text: 3}});
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await user.click(await setup.findByRole('button', {name: TAKE}));
    const dialog = within(await screen.findByRole('dialog'));
    expect(dialog.getByText(/^1,310 articles return to you\. 22 articles have a person's answer, which stays\. 3 articles keep/)).toBeInTheDocument();
    expect(ai.writes).toEqual([]);
    decide('one_person');
    await user.click(dialog.getByRole('button', {name: TAKE}));
    await waitFor(() =>
      expect(ai.writes).toEqual([{action: 'take_back', expected: {returned: 1310, answered: 22, read_at_full_text: 3}}]),
    );
    await waitFor(() => expect(screen.getByRole('heading', {name: '1 left'})).toHaveFocus());
    await waitFor(() => expect(setup.queryByRole('button', {name: TAKE})).toBeNull());
  });

  it('with other figures now, nothing is taken back and it says so', async () => {
    const {ai} = serve(chosen('ai_only', MANAGER), ACCEPTED);
    storedPolicy('ai_only');
    ai.decisions = decisionsRead();
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await user.click(await setup.findByRole('button', {name: TAKE}));
    ai.refuseWrite = () => refused('SCREENING_AI_CHECK_CHANGED');
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', {name: TAKE}));
    expect(await setup.findByText('The figures changed. Look at the new ones and try again.')).toBeInTheDocument();
  });

  it('stays within reach after people were chosen and the AI match turned off, while something of the AI stands', async () => {
    const off = chosen('two_people', MANAGER);
    const {ai} = serve({...off, ai: {title_abstract: {...off.ai!.title_abstract, match: false}}}, FOUND);
    storedPolicy('two_people');
    ai.decisions = decisionsRead();
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await user.click(await setup.findByRole('button', {name: TAKE}));
    expect(within(await screen.findByRole('dialog')).queryByText(/one person decides/)).toBeNull();
  });

  it('waits while a later check is open and people decide', async () => {
    const people = chosen('one_person', MANAGER);
    const {ai} = serve({...people, ai: {title_abstract: {...people.ai!.title_abstract, checking: true}}}, FOUND);
    ai.decisions = decisionsRead();
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await setup.findAllByText('Random check');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(setup.queryByRole('button', {name: TAKE})).toBeNull();
    expect(ai.asked).not.toContain('decisions');
  });

  it('stays during a later check while the AI is who decides', async () => {
    const alone = chosen('ai_only', MANAGER);
    const {ai} = serve({...alone, ai: {title_abstract: {...alone.ai!.title_abstract, checking: true}}}, FOUND);
    storedPolicy('ai_only');
    ai.decisions = decisionsRead();
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    expect(await setup.findByRole('button', {name: TAKE})).toBeInTheDocument();
  });

  it('asks for nothing in a project where the AI was never let decide', async () => {
    const people = chosen('one_person', MANAGER);
    const {ai} = serve({...people, ai: {title_abstract: {...people.ai!.title_abstract, accepted: false}}}, FOUND);
    ai.decisions = decisionsRead();
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await setup.findByRole('button', {name: 'See the result'});
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ai.asked).not.toContain('decisions');
    expect(setup.queryByRole('button', {name: TAKE})).toBeNull();
  });

  it('is absent where nothing the AI decided stands', async () => {
    const {ai} = serve(chosen('one_person', MANAGER), FOUND);
    open(LIST);
    await SCREENS.list();
    const setup = await openSetup();
    await waitFor(() => expect(ai.asked).toContain('decisions'));
    await setup.findByRole('button', {name: 'See the result'});
    expect(setup.queryByRole('button', {name: TAKE})).toBeNull();
  });
});
