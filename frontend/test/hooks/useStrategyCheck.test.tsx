/** The check of the saved query: whose total it keeps, and what it does without a connection. */
import {onlineManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import {HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {afterEach, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {isOutdated, useStrategyCheck} from '@/hooks/search/useStrategyCheck';
import {checkRead, refusal, servePubmed} from '@/test/helpers/searchHarness';
import {queryDefaultOptions} from '@/lib/query-client';

afterEach(() => onlineManager.setOnline(true));

/** The hook for project `p1`, with its total of 812 records. */
async function answered() {
  const pubmed = servePubmed();
  pubmed.answer = () => checkRead({count: 812});
  const client = new QueryClient({defaultOptions: queryDefaultOptions});
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(({projectId, text}) => useStrategyCheck(projectId, text), {
    wrapper,
    initialProps: {projectId: 'p1', text: 'asthma'},
  });
  await waitFor(() => expect(view.result.current.result?.count).toBe(812));
  return {pubmed, ...view};
}

it('the total of a project never stands for another, asked or failed', async () => {
  const {pubmed, result, rerender} = await answered();
  pubmed.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
  const answer = pubmed.hold('check');
  rerender({projectId: 'p2', text: 'asthma'});
  expect(result.current.checking).toBe(true);
  expect(result.current.result).toBeUndefined();
  answer();
  await waitFor(() => expect(result.current.failed).not.toBeNull());
  expect(result.current.result).toBeUndefined();
});

it('offline, a check is tried and fails, and the last total stays', async () => {
  const {pubmed, result, rerender} = await answered();
  act(() => onlineManager.setOnline(false));
  pubmed.answer = () => HttpResponse.error();
  rerender({projectId: 'p1', text: 'asthma more'});
  await waitFor(() => expect(result.current.failed).not.toBeNull());
  expect(result.current.checking).toBe(false);
  expect(result.current.result?.count).toBe(812);
  expect(result.current.askedText).toBe('asthma');
});

it.each([
  ['the saved query, answered', {}, 'asthma', false, false],
  ['an edit not saved', {}, 'asthma', true, true],
  ['a newer query, not answered yet', {}, 'asthma more', false, true],
  // Its answer was forgotten, and it was asked again in vain.
  ['the same query, whose last check failed', {failed: new Error('x')}, 'asthma', false, true],
  ['the same query, asked again and not answered yet', {checking: true}, 'asthma', false, true],
  ['no total at all', {result: undefined, failed: new Error('x')}, 'asthma', false, false],
])('whether a total is an earlier one: %s', (_, over, queryText, unsaved, earlier) => {
  const check = {
    result: checkRead(),
    askedAt: 1,
    askedText: 'asthma',
    checking: false,
    failed: null,
    checkAgain: () => undefined,
    ...over,
  };
  expect(isOutdated(check, queryText, unsaved)).toBe(earlier);
});
