/** The AI match in the list: beside an answered record, and nothing anywhere else. */
import {cleanup, screen, waitFor, within} from '@testing-library/react';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);
const narrow = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsNarrow: () => narrow.value,
}));

import {config} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {backend, CHANGEABLE, mine, mount, ONE, pause, TWO} from '@/test/helpers/openedRecord';
import {serveAi} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();

const ON = {ai: {title_abstract: {match: true, shows: 'after', checking: false, accepted: false}}} as Partial<ScreeningConfigRead>;
const AI_ONE = config({...ONE, ...ON});
const recordRow = (name: string) => screen.getByText(`${name} title`).closest<HTMLElement>('[data-record-row]')!;

beforeEach(() => {
  localStorage.clear();
  narrow.value = false;
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

describe('The AI match in the list', () => {
  it.each([false, true])('says nothing beside an unanswered record; on a phone: %s', async (isNarrow) => {
    narrow.value = isNarrow;
    backend({1: CHANGEABLE, 2: {status: 'awaiting_me'}, 3: CHANGEABLE});
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71, above_line: false};
    ai.results.a3 = {state: 'not_scored', why_not_scored: 'no_abstract'};
    mount(AI_ONE, 'title_abstract&show=all');
    expect(await screen.findByText('71')).toBeVisible();
    expect(recordRow('Barros')).toHaveTextContent('AI match 71 Below the line');
    // A card has no column head to name the number.
    const name = within(recordRow('Barros')).getByText('AI match');
    expect(name.classList.contains('sr-only')).toBe(!isNarrow);
    expect(recordRow('Dias')).toHaveTextContent('Not scored: no abstract');
    expect(recordRow('Costa')).not.toHaveTextContent(/AI|scored|line/);
    expect(ai.askedResults).toEqual(['a1', 'a3']);
  });

  it('has no sort or filter by match', async () => {
    backend({1: CHANGEABLE});
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71, above_line: true};
    mount(AI_ONE, 'title_abstract&show=all');
    await screen.findByText('71');
    const head = screen.getByRole('columnheader', {name: 'AI match'});
    expect(within(head).queryByRole('button')).toBeNull();
    expect(head).not.toHaveAttribute('aria-sort');
    expect(screen.queryByRole('button', {name: /match|sort|filter/i})).toBeNull();
  });

  it.each([
    ['the AI off', ONE, CHANGEABLE],
    ['who does not review', {...AI_ONE, can_review: false}, CHANGEABLE],
    ['a second answer to come', config({...TWO, ...ON}), {status: 'awaiting_others' as const, my_decision: mine('d1', 'exclude')}],
  ])('asks for nothing with %s', async (_, cfg, read) => {
    backend({1: read});
    const ai = serveAi();
    ai.results.a1 = {state: 'shown', match: 71};
    mount(cfg, 'title_abstract&show=all');
    await screen.findByText('Barros title');
    await pause(300);
    expect(ai.askedResults).toEqual([]);
    expect(screen.queryByText('71')).toBeNull();
  });

  it('that did not load leaves the list as it is', async () => {
    backend({1: CHANGEABLE});
    const ai = serveAi();
    ai.fails = true;
    mount(AI_ONE, 'title_abstract&show=all');
    await waitFor(() => expect(ai.askedResults).toEqual(['a1']));
    await pause(50);
    expect(screen.getByText('Barros title')).toBeVisible();
  });
});
