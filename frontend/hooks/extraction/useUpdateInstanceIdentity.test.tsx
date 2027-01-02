import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {renderHook} from '@testing-library/react';
import type {ReactNode} from 'react';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {ApiError} from '@/integrations/api/client';

import {useUpdateInstanceIdentity} from './useUpdateInstanceIdentity';

const updateInstanceIdentity = vi.hoisted(() => vi.fn());

vi.mock('@/integrations/api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/integrations/api/client')>();
  return {...actual, updateInstanceIdentity};
});
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

function wrapper({children}: {children: ReactNode}) {
  const client = new QueryClient({
    defaultOptions: {queries: {retry: false, gcTime: 0}, mutations: {retry: false}},
  });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const args = {
  instanceId: 'i1',
  body: {projectId: 'p1', articleId: 'a1', templateId: 't1', entityKey: 'x'},
};

describe('useUpdateInstanceIdentity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('says the new name', async () => {
    updateInstanceIdentity.mockResolvedValue({id: 'i1', label: 'Placebo'});
    const {result} = renderHook(() => useUpdateInstanceIdentity('run-1'), {wrapper});
    await result.current.mutateAsync(args);
    expect(toast.success).toHaveBeenCalledExactlyOnceWith('Renamed to “Placebo”');
  });

  it('leaves a refusal to the dialog, which stands open and says it', async () => {
    updateInstanceIdentity.mockRejectedValue(new ApiError('NOT_FOUND', 'Instance i1 not found', 404));
    const {result} = renderHook(() => useUpdateInstanceIdentity('run-1'), {wrapper});
    await expect(result.current.mutateAsync(args)).rejects.toThrow();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
