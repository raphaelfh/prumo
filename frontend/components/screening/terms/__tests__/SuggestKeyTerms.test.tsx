/** Suggested key terms: never beside an unanswered record, and in use only by a press. */
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
const member = vi.hoisted(() => ({isManager: false}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({
    role: member.isManager ? 'manager' : 'reviewer',
    isManager: member.isManager,
    loading: false,
    reload: async () => {},
  }),
}));
const clear = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/extraction/useLlmEngine', () => ({
  useClearMyEngine: () => ({mutate: clear, isPending: false, isError: false}),
}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);
vi.mock('@/services/articlesService', async (original) => ({
  ...(await original<typeof import('@/services/articlesService')>()),
  fetchArticle: vi.fn(async () => ({ok: true, data: {doi: null}})),
  fetchMainFileInfo: vi.fn(async () => ({ok: true, data: null})),
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));

import {assignmentFor, fail, ok} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {
  SuggestedKeyTerm,
  TermSuggestionChoice,
  TermSuggestionRun,
  TermSuggestionsRead,
} from '@/services/termSuggestionsService';
import {stopAnswerClock} from '@/test/helpers/answerClock';
import {keepTerms, listed, marked, PROTOCOL, settle} from '@/test/helpers/keyTerms';
import {backend, key, listRow, mine, mount, ONE, outcome, reading} from '@/test/helpers/openedRecord';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
stopAnswerClock();
beforeEach(() => {
  clearAnswerQueues();
  localStorage.clear();
  member.isManager = false;
  clear.mockReset();
});

const URL = '*/api/v1/screening/assignments/:assignmentId/term-suggestions';
const TITLE = 'Suggested by the AI, not in use';
const WAITS = 'Suggestions wait until you answer this article.';
const SENDS =
  'Sends to Model X, on your key or the key of the project: the criteria, the keywords and your own terms. No article is sent.';

const candidate = (index: number, text: string, more: Partial<SuggestedKeyTerm> = {}): SuggestedKeyTerm => ({
  index,
  text,
  criterion_id: 'c1',
  criterion_text: 'Adults',
  side: 'include',
  reason: `Why ${text}`,
  count: 14,
  ...more,
});
const run = (more: Partial<TermSuggestionRun> = {}): TermSuggestionRun => ({
  id: 'r1',
  request_id: 'q1',
  status: 'done',
  error_code: null,
  model: 'Model X',
  candidates: [
    candidate(0, 'ward'),
    candidate(1, 'nursing home', {criterion_id: 'c2', criterion_text: 'Home care', count: 1}),
    candidate(2, 'mice', {criterion_id: 'c9', criterion_text: 'Old words', side: 'exclude', count: 1200}),
  ],
  ...more,
});
const state = (more: Partial<TermSuggestionsRead> = {}): TermSuggestionsRead => ({
  answer_first: false,
  model: 'Model X',
  engine_token: 'tok',
  engine_problem: null,
  missing: null,
  run: null,
  ...more,
});

/** Suggestions of the person, wherever they are read. */
function suggest(start: TermSuggestionsRead) {
  const kept = {
    now: start,
    asked: [] as string[],
    starts: [] as {request_id: string; engine_token: string}[],
    choices: [] as {at: string; runId: string; body: TermSuggestionChoice}[],
    refusals: [] as (() => ReturnType<typeof fail>)[],
    /** What a start makes. */
    next: run({status: 'running', candidates: []}),
    hold: null as Promise<void> | null,
    holdChoice: null as Promise<void> | null,
  };
  server.use(
    http.get(URL, async ({params}) => {
      kept.asked.push(params.assignmentId as string);
      if (kept.hold) await kept.hold;
      return ok(kept.now);
    }),
    http.post(URL, async ({request}) => {
      const body = (await request.json()) as {request_id: string; engine_token: string};
      kept.starts.push(body);
      const refused = kept.refusals.shift()?.();
      if (refused) return refused;
      kept.now = {...kept.now, run: {...kept.next, request_id: body.request_id}};
      return ok(kept.now);
    }),
    http.post(`${URL}/:runId/choices`, async ({params, request}) => {
      const body = (await request.json()) as TermSuggestionChoice;
      kept.choices.push({at: params.assignmentId as string, runId: params.runId as string, body});
      if (kept.holdChoice) await kept.holdChoice;
      const refused = kept.refusals.shift()?.();
      if (refused) return refused;
      return ok(kept.now);
    }),
  );
  return kept;
}

const ANSWERED = {status: 'decided', my_decision: mine('d1', 'include'), can_change: true, outcome: outcome('solo', 'include')} as const;
const CFG = {...ONE, exclusion_reasons: ['Animal study']};

async function open(answered = true, terms = keepTerms(), place = 'title_abstract&article=art1&list=1') {
  const {article} = assignmentFor(listRow(1));
  const read = {article: {...article, abstract: 'Adults on a ward.'}};
  backend({1: answered ? {...read, ...ANSWERED} : read, 2: {}}, {inclusion: ['Adults', 'Home care']});
  mount(CFG, place);
  await reading('Barros');
  key('w');
  await screen.findByRole('heading', {name: 'Key terms'});
  return terms;
}
const box = () => screen.findByRole('region', {name: TITLE});
const view = () => screen.getByRole('complementary', {name: 'Key terms'});
const suggestButton = () => screen.findByRole('button', {name: 'Suggest terms'});
const texts = async () => within(await box()).queryAllByRole('listitem').map((row) => row.textContent);

describe('beside a record without an answer', () => {
  it('says only that they wait, and asks for nothing', async () => {
    const kept = suggest(state({run: run()}));
    await open(false, undefined, 'title_abstract&read=1');
    expect(within(await box()).getByText(WAITS)).toBeInTheDocument();
    await settle();
    expect(within(await box()).queryByRole('button')).toBeNull();
    expect(kept.asked).toEqual([]);
    expect(screen.queryByText('ward')).toBeNull();
  });

  it('shows nothing of a server that says so, whatever the page thought', async () => {
    suggest({answer_first: true} as TermSuggestionsRead);
    await open();
    expect(await screen.findByText(WAITS)).toBeInTheDocument();
  });

  it('the next record empties at once, and a late reply of the last one is not drawn', async () => {
    const kept = suggest(state({run: run()}));
    let release = () => {};
    kept.hold = new Promise<void>((resolve) => (release = resolve));
    await open();
    await waitFor(() => expect(kept.asked).toEqual(['a1']));
    await userEvent.keyboard('{Escape}');
    key('Escape');
    await userEvent.click(await screen.findByRole('button', {name: /^Continue/}));
    await reading('Costa');
    key('w');
    release();
    expect(await screen.findByText(WAITS)).toBeInTheDocument();
    await settle();
    expect(kept.asked).toEqual(['a1']);
    expect(screen.queryByText('nursing home')).toBeNull();
  });
});

describe('asking', () => {
  it('says the model and what is sent beside the button', async () => {
    suggest(state());
    await open();
    expect(await suggestButton()).toHaveAccessibleDescription(SENDS);
  });

  it('starts once, says that it runs, and draws what came', async () => {
    const kept = suggest(state());
    await open();
    await userEvent.click(await suggestButton());
    expect(await screen.findByText('Asking the AI...')).toBeInTheDocument();
    await userEvent.click(await suggestButton());
    expect(kept.starts).toEqual([{request_id: expect.any(String), engine_token: 'tok'}]);
    kept.now = {...kept.now, run: run({request_id: kept.starts[0].request_id})};
    await waitFor(async () => expect(await texts()).toHaveLength(3), {timeout: 8000});
    expect(screen.getByText('Model: Model X')).toBeInTheDocument();
  }, 15_000);

  it('a start without an answer is tried again under the same id', async () => {
    const kept = suggest(state());
    kept.refusals = [() => fail(502, 'BAD_GATEWAY')];
    await open();
    await userEvent.click(await suggestButton());
    expect(await screen.findByText(/it will not start twice/)).toBeInTheDocument();
    await userEvent.click(await suggestButton());
    await waitFor(() => expect(kept.starts).toHaveLength(2));
    expect(kept.starts[1].request_id).toBe(kept.starts[0].request_id);
  });

  it('another engine by now is said, and the next press is another request', async () => {
    const kept = suggest(state());
    kept.refusals = [() => fail(409, 'ENGINE_CHANGED')];
    await open();
    await userEvent.click(await suggestButton());
    expect(await screen.findByText(/The AI model was changed/)).toBeInTheDocument();
    await userEvent.click(await suggestButton());
    await waitFor(() => expect(kept.starts).toHaveLength(2));
    expect(kept.starts[1].request_id).not.toBe(kept.starts[0].request_id);
  });

  it('a run that failed says why, and Retry starts another', async () => {
    const kept = suggest(state({run: run({status: 'failed', error_code: 'TIMEOUT', candidates: []})}));
    await open();
    expect(await screen.findByText('The AI took too long.')).toBeInTheDocument();
    await userEvent.click(within(await box()).getByRole('button', {name: 'Retry'}));
    await waitFor(() => expect(kept.starts).toHaveLength(1));
    expect(await suggestButton()).toHaveFocus();
  });

  it('says when nothing was found', async () => {
    suggest(state({run: run({status: 'nothing', candidates: []})}));
    await open();
    expect(await screen.findByText('The AI suggested no other term.')).toBeInTheDocument();
  });
});

describe('what stands in the way', () => {
  it.each([
    ['MISSING_API_KEY', 'Add an AI key', '/settings?tab=integrations'],
    ['ENGINE_RETIRED', 'Choose an AI engine', '/projects/p1?tab=settings&section=ai-engine'],
  ] as const)('%s has its way on', async (engine_problem, name, href) => {
    member.isManager = true;
    suggest(state({engine_problem, model: null, engine_token: null}));
    await open();
    expect(await screen.findByRole('link', {name})).toHaveAttribute('href', href);
    expect(screen.queryByRole('button', {name: 'Suggest terms'})).toBeNull();
  });

  it.each(['OWN_ENGINE_RETIRED', 'LLM_ENDPOINT_UNAVAILABLE'] as const)('%s goes back to the engine of the project', async (engine_problem) => {
    suggest(state({engine_problem, model: null, engine_token: null}));
    await open();
    await userEvent.click(await screen.findByRole('button', {name: "Use the project's engine"}));
    expect(clear).toHaveBeenCalledOnce();
  });

  it.each([
    ['criteria', 'The protocol has no criteria to suggest terms for.'],
    ['ai_switch', 'The protocol is withheld from the AI.'],
  ] as const)('missing %s: a manager gets the way, another member who has it', async (missing, text) => {
    suggest(state({missing}));
    await open();
    expect(await screen.findByText(`${text} A manager of the project can change that.`)).toBeInTheDocument();
    expect(within(await box()).queryByRole('link')).toBeNull();
  });

  it('a manager goes to the protocol', async () => {
    member.isManager = true;
    suggest(state({missing: 'ai_switch'}));
    await open();
    expect(await screen.findByRole('link', {name: 'Open Protocol'})).toHaveAttribute(
      'href',
      '/projects/p1?tab=protocol&section=eligibility',
    );
  });
});

describe('Use and Dismiss', () => {
  it('each has its criterion, its count and its reason, as text', async () => {
    const odd = '<b>ward</b>';
    suggest(state({run: run({candidates: [candidate(0, odd), ...run().candidates.slice(1)]})}));
    await open();
    await screen.findByText(odd);
    expect((await texts()).map((text) => text!.replace(/Use,.*/, ''))).toEqual([
      `${odd}1 Adults · in 14 articlesWhy ${odd}`,
      'nursing home2 Home care · in 1 articleWhy nursing home',
      'miceOld words · in 1,200 articlesWhy mice',
    ]);
    expect([...marked(), ...listed()].join()).not.toContain('nursing');
  });

  it('Use goes to the address of the record, underlines at once, and moves on to the next', async () => {
    const kept = suggest(state({run: run()}));
    let release = () => {};
    kept.holdChoice = new Promise<void>((resolve) => (release = resolve));
    const terms = await open();
    await userEvent.click(await screen.findByRole('button', {name: 'Use, “ward”'}));
    expect(marked().map((word) => word.split(':')[0])).toContain('ward');
    expect(screen.getByRole('button', {name: 'Use, “nursing home”'})).toHaveFocus();
    await waitFor(() =>
      expect(kept.choices).toEqual([{at: 'a1', runId: 'r1', body: {candidate: 0, choice: 'used'}}]),
    );
    release();
    expect(await within(view()).findByText('Added to criterion 1.')).toBeInTheDocument();
    expect(await texts()).toHaveLength(2);
    expect(terms.added).toEqual([]);
  });

  it('one that was not stored comes back, and the page says so with Retry', async () => {
    const kept = suggest(state({run: run()}));
    kept.refusals = [() => fail(500, 'NO')];
    await open();
    await userEvent.click(await screen.findByRole('button', {name: 'Use, “ward”'}));
    expect(await within(view()).findByText(/^“ward” was not added\./)).toBeInTheDocument();
    expect(await screen.findByRole('button', {name: 'Use, “ward”'})).toBeInTheDocument();
    expect(marked().join()).not.toContain('ward');
    await userEvent.click(screen.getByRole('button', {name: 'Retry, “ward”'}));
    await waitFor(() => expect(kept.choices).toHaveLength(2));
    await waitFor(() => expect(screen.queryByRole('button', {name: 'Use, “ward”'})).toBeNull());
  });

  it('Dismiss leaves the row with Undo, and both go in their order', async () => {
    const kept = suggest(state({run: run()}));
    const terms = await open();
    await userEvent.click(await screen.findByRole('button', {name: 'Dismiss ward'}));
    const undo = screen.getByRole('button', {name: 'Undo, “ward”'});
    expect(undo).toHaveFocus();
    await userEvent.click(undo);
    expect(screen.getByRole('button', {name: 'Use, “ward”'})).toHaveFocus();
    await waitFor(() => expect(kept.choices.map(({body}) => body.choice)).toEqual(['dismissed', 'undismissed']));
    expect(terms.changes).toEqual([]);
  });
});

describe('who sees them', () => {
  it('nobody who may not review, and nothing is asked for', async () => {
    const kept = suggest(state({run: run()}));
    await open(true, keepTerms({...PROTOCOL, can_add: false}));
    await screen.findByRole('heading', {name: '1 Adults'});
    expect(screen.queryByRole('region', {name: TITLE})).toBeNull();
    expect(kept.asked).toEqual([]);
  });

  it('nothing outside the view tells of them', async () => {
    const kept = suggest(state({run: run()}));
    await open();
    await screen.findByText('nursing home');
    const {length} = kept.asked;
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByText('nursing home')).toBeNull();
    await settle();
    expect(kept.asked).toHaveLength(length);
  });

  it('an API without them shows no section', async () => {
    await open();
    await screen.findByRole('heading', {name: '1 Adults'});
    await settle();
    expect(screen.queryByRole('region', {name: TITLE})).toBeNull();
  });
});
