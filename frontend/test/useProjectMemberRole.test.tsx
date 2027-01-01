/**
 * The caller's role in a project: one read for every place that asks, which follows a change of the
 * team, and a read that failed can be asked for again.
 */
import type {ReactNode} from 'react';
import {QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import {beforeEach, expect, it, vi} from 'vitest';

const h = vi.hoisted(() => ({role: 'manager', readRole: vi.fn(), update: vi.fn()}));
vi.mock('@/services/projectSettingsService', () => ({getProjectMemberRole: h.readRole}));
vi.mock('@/services/projectTeamService', () => ({updateMemberRole: h.update}));
vi.mock('@/services/projectsService', () => ({
  listProjectsForDashboard: async () => ({
    ok: true,
    data: [{id: 'p1', name: 'P', project_members: [{user_id: 'u1', role: h.role}]}],
  }),
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {useUpdateMemberRole} from '@/hooks/project/useProjectTeam';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {useProjectsQuery} from '@/hooks/useProjectsQuery';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import {isProjectManager} from '@/types/project';

const app = () => {
  const client = new AppQueryClient({
    defaultOptions: {...queryDefaultOptions, queries: {...queryDefaultOptions.queries, retry: false}},
  });
  return ({children}: {children: ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
};

beforeEach(() => {
  vi.clearAllMocks();
  h.role = 'manager';
  h.readRole.mockImplementation(async () => ({ok: true, data: h.role}));
  h.update.mockImplementation(async (_project: string, _member: string, role: string) => {
    h.role = role;
    return {ok: true, data: null};
  });
});

it('a role that could not be read is null, and reload reads it again', async () => {
  h.readRole.mockResolvedValueOnce({ok: false, error: new Error('no network')});
  const {result} = renderHook(() => useProjectMemberRole('p1'), {wrapper: app()});
  expect(result.current.loading).toBe(true);
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current).toMatchObject({role: null, isManager: false});

  await act(async () => result.current.reload());
  await waitFor(() => expect(result.current).toMatchObject({role: 'manager', isManager: true, loading: false}));
  expect(h.readRole).toHaveBeenLastCalledWith('p1', 'u1');
});

it('without a project nothing is read, and nothing is waited for', () => {
  const {result} = renderHook(() => useProjectMemberRole(''), {wrapper: app()});
  expect(result.current).toMatchObject({role: null, isManager: false, loading: false});
  expect(h.readRole).not.toHaveBeenCalled();
});

it('a manager who lowers their own role is one nowhere any more', async () => {
  const wrapper = app();
  const settings = renderHook(
    () => ({mine: useProjectMemberRole('p1'), other: useProjectMemberRole('p1'), list: useProjectsQuery(), change: useUpdateMemberRole('p1')}),
    {wrapper},
  );
  const now = () => settings.result.current;
  await waitFor(() => expect(now().mine.isManager).toBe(true));
  await waitFor(() => expect(now().list.data).toBeDefined());

  await act(() => now().change.mutateAsync({memberId: 'm1', role: 'viewer'}));

  await waitFor(() => expect(now().mine).toMatchObject({role: 'viewer', isManager: false}));
  expect(now().other.isManager).toBe(false);
  await waitFor(() => expect(isProjectManager(now().list.data![0], 'u1')).toBe(false));
});
