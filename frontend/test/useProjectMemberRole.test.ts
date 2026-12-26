/** The caller's role in a project: a read that failed can be asked for again. */
import {act, renderHook, waitFor} from '@testing-library/react';
import {expect, it, vi} from 'vitest';

const getProjectMemberRole = vi.hoisted(() => vi.fn());
vi.mock('@/services/projectSettingsService', () => ({getProjectMemberRole}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';

it('a role that could not be read is null, and reload reads it again', async () => {
  getProjectMemberRole.mockResolvedValueOnce({ok: true, data: null});
  const {result} = renderHook(() => useProjectMemberRole('p1'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  expect(result.current).toMatchObject({role: null, isManager: false});

  getProjectMemberRole.mockResolvedValueOnce({ok: true, data: 'manager'});
  await act(async () => result.current.reload());
  expect(result.current).toMatchObject({role: 'manager', isManager: true, loading: false});
  expect(getProjectMemberRole).toHaveBeenCalledTimes(2);
  expect(getProjectMemberRole).toHaveBeenLastCalledWith('p1', 'u1');
});
