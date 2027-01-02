/** `L`, from the list and from beside a record. */
import {fireEvent, screen, waitFor} from '@testing-library/react';
import {http} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1', user: {id: 'u1'}})}));
vi.mock('@/hooks/hitl/useProjectMembers', () => ({useProjectMembers: () => ({data: []})}));
vi.mock('@/hooks/useProjectMemberRole', async () => (await import('@/test/helpers/memberRole')).memberRoleMock);
vi.mock('@/services/articleScopeService', async () => (await import('@/test/helpers/scopeMocks')).scopeServiceMock([]));

import {config, MANAGER, ok} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {serveAi} from '@/test/helpers/screeningAi';
import {backend, FULL_TEXT, open, POLICY_URL, press, SCREENS, setupPanel} from '@/test/helpers/screeningTab';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();
beforeEach(() => {
  localStorage.clear();
  clearAnswerQueues();
});

const ON = {ai: {title_abstract: {match: true, shows: 'after', checking: false, accepted: false}}} as Partial<ScreeningConfigRead>;

describe('L', () => {
  it.each([
    ['list', 'screeningTab=title_abstract'],
    ['queue', 'screeningTab=title_abstract&read=1'],
    ['record', 'screeningTab=title_abstract&article=art2'],
  ] as const)('opens Setup at the line, from the %s', async (name, place) => {
    const ai = serveAi();
    backend(config({...MANAGER, ...FULL_TEXT, ...ON}));
    server.use(
      http.get(POLICY_URL, () =>
        ok({
          title_abstract: {id: 'ta-1', decides: 'one_person', ai_match: true, line: null},
          full_text: null,
          reviewer_capable: 2,
          can_remove_full_text: true,
        }),
      ),
    );
    open(place);
    await SCREENS[name]();
    press('l');
    await setupPanel();
    await waitFor(() => expect(screen.getByRole('slider', {name: 'Line'})).toHaveFocus());
    // Nothing of one record was asked for: the differences are the number on To resolve.
    expect([...ai.askedResults, ...ai.askedFindings]).toEqual([]);
    expect(new Set(ai.asked)).toEqual(new Set(['progress', 'offer', 'differences', 'check']));
    // A slider takes no text: Esc leaves Setup from it.
    fireEvent.keyDown(screen.getByRole('slider', {name: 'Line'}), {key: 'Escape'});
    await waitFor(() => expect(screen.queryByRole('complementary', {name: 'Setup'})).toBeNull());
  });

  it('is in the list of keys only where it does something', async () => {
    serveAi();
    backend(config({...MANAGER, ...FULL_TEXT, ...ON}));
    const {unmount} = open('screeningTab=title_abstract');
    await SCREENS.list();
    press('?', {shiftKey: true});
    expect(await screen.findByText('The line of the AI match')).toBeInTheDocument();
    unmount();
    localStorage.clear();

    const ai = serveAi();
    backend(config({...MANAGER, ...FULL_TEXT}));
    open('screeningTab=title_abstract');
    await SCREENS.list();
    press('l');
    expect(screen.queryByRole('complementary', {name: 'Setup'})).toBeNull();
    press('?', {shiftKey: true});
    await screen.findByText('Show the keys');
    expect(screen.queryByText('The line of the AI match')).toBeNull();
    expect(ai.asked).toEqual([]);
  });
});
