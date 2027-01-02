/** What the AI decided alone, in the lists and on the record: never as a person's answer, and always open to one. */
import {act, cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({useProjectMembers: () => ({data: []})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);

import {assignmentFor} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningAiFindingsRead} from '@/services/screeningAiService';
import type {ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';
import {stopAnswerClock} from '@/test/helpers/answerClock';
import * as opened from '@/test/helpers/openedRecord';
import {address, answered, config, heading, MANAGER, onAiMatch, renderPage, restartRows, row, serve, VIEWER} from '@/test/helpers/recordsPage';
import {checkRead, decisionsRead, FOUND, serveAi} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();
beforeEach(() => {
  localStorage.clear();
  restartRows();
  onAiMatch.mockClear();
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

const only = (over: Partial<ScreeningConfigRead> = {}, checking = false) =>
  config({
    title_abstract_decides: 'ai_only',
    ai: {title_abstract: {match: true, shows: 'after', checking, accepted: false}},
    ...over,
  } as Partial<ScreeningConfigRead>);
const byAi = (decision: 'exclude' | 'include', over: Partial<ScreeningRecordRow> = {}) =>
  row({
    status: decision === 'exclude' ? 'excluded' : 'included',
    outcome: decision,
    outcome_kind: 'ai',
    ai_decision: {decision, criterion: decision === 'exclude' ? 'Animal study' : null},
    ...over,
  });
const filter = (name: RegExp) => screen.queryByRole('button', {name});
const rowOf = (title: string) => screen.getByText(title).closest<HTMLElement>('tr, li, [data-row]')!;
/** Neither the mark nor the hue of a person's answer. */
const looksLikeNobodys = (node: HTMLElement) => {
  expect(node.querySelector('[class*="answer-exclude"], [class*="answer-include"]')).toBeNull();
  expect(node.querySelector('[class*="destructive"], [class*="success"]')).toBeNull();
};

describe('the page of Title & abstract', () => {
  it('says that nobody has read what the AI excluded, and one filter shows it in the starting order', async () => {
    serveAi();
    serve(
      [byAi('exclude', {queue_rank: 8}), answered(1), byAi('include'), byAi('exclude', {queue_rank: 2}), row()],
      only(),
    );
    const {user} = renderPage();
    await heading('1 left');
    expect(screen.getByText('The AI excluded 2 articles. Nobody has read them.')).toBeInTheDocument();
    expect(filter(/^Answered 1$/)).toBeInTheDocument();
    await user.click(filter(/^Excluded by AI 2$/)!);
    expect(address()).toContain('show=ai_excluded');
    expect([...document.querySelectorAll('[data-row-open]')].map((one) => one.textContent)).toEqual(['Record 4', 'Record 1']);
    expect(within(rowOf('Record 1')).getByText('AI: Excluded')).toBeInTheDocument();
    expect(within(rowOf('Record 1')).getByText('Animal study')).toBeInTheDocument();
    looksLikeNobodys(rowOf('Record 1'));
  });

  it('All names the kept ones too, under a heading that is not "Your answer"', async () => {
    serveAi();
    serve([byAi('include'), answered(1)], only());
    renderPage();
    await heading('None left');
    expect(within(rowOf('Record 1')).getByText('AI: Kept')).toBeInTheDocument();
    looksLikeNobodys(rowOf('Record 1'));
    expect(screen.getByRole('columnheader', {name: 'Decision'})).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', {name: 'Your answer'})).toBeNull();
    expect(screen.queryByText(/Nobody has read/)).toBeNull();
    expect(filter(/Excluded by AI/)).toBeNull();
  });

  it('one record, in the singular; without any the address of the filter shows the usual list', async () => {
    serveAi();
    serve([byAi('exclude'), row()], only());
    const {unmount} = renderPage();
    expect(await screen.findByText('The AI excluded 1 article. Nobody has read it.')).toBeInTheDocument();
    unmount();
    serve([row()], only());
    renderPage({at: '&show=ai_excluded'});
    await heading('1 left');
    expect(filter(/^To screen/)).toHaveAttribute('aria-pressed', 'true');
  });

  it('asks for no match of a record that only the AI decided', async () => {
    const ai = serveAi();
    serve([byAi('exclude'), row()], only());
    renderPage({at: '&show=ai_excluded'});
    await screen.findByText('AI: Excluded');
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(ai.askedResults).toEqual([]);
    expect(screen.queryByRole('columnheader', {name: 'AI match'})).toBeNull();
  });

  it('a viewer reads both counts apart, the outcome and its criterion', async () => {
    serveAi();
    serve([byAi('exclude'), byAi('exclude'), answered(1, {my_decision: null, outcome: 'include', outcome_kind: 'solo'}), row({status: 'in_review'})], only(VIEWER));
    renderPage();
    await heading('4 articles. 1 decided by people, 2 by the AI.');
    expect(screen.getByText('The AI excluded 2 articles. Nobody has read them.')).toBeInTheDocument();
    expect(within(rowOf('Record 1')).getByText('AI: Excluded')).toBeInTheDocument();
    expect(within(rowOf('Record 1')).getByText('Animal study')).toBeInTheDocument();
  });

  it('while a later check is open the word stays, and the criterion of a list read before it is not there', async () => {
    serveAi();
    serve([byAi('exclude'), row()], only({}, true));
    renderPage({at: '&show=ai_excluded'});
    expect(await screen.findByText('AI: Excluded')).toBeInTheDocument();
    expect(screen.queryByText('Animal study')).toBeNull();
  });
});

describe('records that the check does not cover', () => {
  const covered = (over: Parameters<typeof checkRead>[0], notCovered = 240) => {
    const ai = serveAi();
    ai.decisions = decisionsRead({not_covered: notCovered});
    ai.check = checkRead({state: 'result', ...over});
    return ai;
  };

  it('are named for a manager, with the way to a new check only where one can start', async () => {
    covered({can_start: true});
    serve([row()], only(MANAGER));
    const {user, unmount} = renderPage();
    const said = await screen.findByText('240 articles are not covered by the check. You answer them, or start a new check.');
    expect(said.parentElement).not.toHaveAttribute('data-news');
    await user.click(within(said.parentElement!).getByRole('button', {name: 'Open Setup'}));
    expect(onAiMatch).toHaveBeenCalledTimes(1);
    unmount();

    covered({can_start: false, why_not: 'too_few'}, 1);
    renderPage();
    const one = await screen.findByText('1 article is not covered by the check. You answer it.');
    expect(within(one.parentElement!).queryByRole('button')).toBeNull();
    // It only informs, so one such line shows at a time.
    expect(one.parentElement).toHaveAttribute('data-news');
  });

  it('are not named to others, nor when there are none', async () => {
    const ai = covered({can_start: true});
    serve([row()], only());
    const {unmount} = renderPage();
    await heading('1 left');
    expect(ai.asked).not.toContain('decisions');
    unmount();
    covered({can_start: true}, 0);
    serve([row()], only(MANAGER));
    renderPage();
    await heading('1 left');
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByText(/not covered/)).toBeNull();
  });
});

describe('a record the AI decided', () => {
  const {backend, mount, reading, key, button, answers, noAnswers, outcome} = opened;
  const AIS = {status: 'decided', can_answer: true, outcome: outcome('ai', 'exclude')} as const;
  const AGAINST: ScreeningAiFindingsRead = {
    ...FOUND,
    findings: [
      {kind: 'exclusion', text: 'Animal study', verdict: 'met', speaks_against: true, quotes: [
        {source: 'abstract', text: 'Adults walked', start: 0, end: 13},
      ]},
    ],
  };
  const CRITERION = 'Animal study';
  function serveOne(over: object = {}) {
    const abstract = {...assignmentFor(opened.listRow(1)).article, abstract: 'Adults walked every day.'};
    const served = backend({1: {...AIS, article: abstract, ...over}, 2: {status: 'awaiting_me'}}, {inclusion: ['Adults']});
    served.state.byAi.set('a1', {decision: 'exclude', criterion: CRITERION});
    const ai = serveAi();
    ai.findings.a1 = AGAINST;
    return {...served, ai};
  }
  const OPEN = 'title_abstract&show=ai_excluded&article=art1';
  const barSays = (text: string) => screen.getAllByText(text).length > 0;

  it('shows the criterion and the quote before any answer, and takes E, M and I', async () => {
    const {state, ai} = serveOne();
    mount(only({exclusion_reasons: [CRITERION]}), OPEN);
    await reading('Barros');
    expect(answers()).toEqual(['Exclude', 'Maybe', 'Include']);
    expect(screen.getByText('AI: Excluded')).toBeInTheDocument();
    expect(barSays(CRITERION)).toBe(true);
    await waitFor(() => expect(ai.askedFindings).toEqual(['a1']));
    expect((await screen.findAllByText(/Adults walked/)).length).toBeGreaterThan(1);
    expect(screen.queryByRole('button', {name: /Show now/})).toBeNull();
    key('i');
    await waitFor(() => expect(state.decisions).toMatchObject([{id: 'a1', decision: 'include'}]));
    await waitFor(() => expect(opened.address()).toBe('title_abstract&show=ai_excluded'));
  });

  it("then it is mine and can be changed; Undo gives the AI's back and opens nothing", async () => {
    const {state} = serveOne();
    mount(only({exclusion_reasons: [CRITERION]}), OPEN);
    await reading('Barros');
    key('i');
    await waitFor(() => expect(state.decisions).toHaveLength(1));
    await userEvent.click(await screen.findByRole('button', {name: /Look again/}));
    await reading('Barros');
    expect(screen.queryByText('AI: Excluded')).toBeNull();
    expect(button('Keep Include')).toBeInTheDocument();
    await userEvent.click(button('Undo'));
    await waitFor(() => expect(state.undone).toHaveLength(1));
    expect(await screen.findByText('AI: Excluded')).toBeInTheDocument();
    expect(opened.address()).toContain('article=art1');
    expect(answers()).toEqual(['Exclude', 'Maybe', 'Include']);
  });

  it('takes no answer once full text has one, and says so', async () => {
    serveOne({can_answer: false});
    mount(only({exclusion_reasons: [CRITERION]}), OPEN);
    await reading('Barros');
    noAnswers();
    expect(screen.getByText('AI: Excluded')).toBeInTheDocument();
    expect(screen.getByText('This article already has a full-text answer.')).toBeInTheDocument();
  });

  it('a viewer reads the criterion and no quote, and nothing is asked for', async () => {
    const {ai} = serveOne({can_answer: false});
    mount(only({...VIEWER, exclusion_reasons: [CRITERION]}), 'title_abstract&article=art1');
    await reading('Barros');
    noAnswers();
    expect(screen.getByText('AI: Excluded')).toBeInTheDocument();
    expect(barSays(CRITERION)).toBe(true);
    await opened.pause(50);
    expect(ai.askedFindings).toEqual([]);
    expect(screen.queryByText('This article already has a full-text answer.')).toBeNull();
  });

  it('while a later check is open the word stays, and neither the criterion read before it nor a finding is there', async () => {
    const {ai} = serveOne();
    mount(only({exclusion_reasons: []}, true), OPEN);
    await reading('Barros');
    expect(screen.getByText('AI: Excluded')).toBeInTheDocument();
    expect(answers()).toEqual(['Exclude', 'Maybe', 'Include']);
    await opened.pause(50);
    expect(screen.queryByText(CRITERION)).toBeNull();
    expect(ai.askedFindings).toEqual([]);
  });
});
