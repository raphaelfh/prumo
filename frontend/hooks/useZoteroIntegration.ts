/** The person's Zotero credentials, and whether Zotero accepts them. */
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';

import {meKeys} from '@/lib/query-keys';
import {
  disconnectZotero,
  loadZoteroIntegration,
  saveZoteroCredentials,
  testZoteroConnection,
} from '@/services/zoteroImportService';
import type {ZoteroConnection, ZoteroCredentialsInput, ZoteroIntegration} from '@/types/zotero';

/** The saved credentials; null when there are none. Saved does not mean accepted. */
export function useZoteroIntegration() {
  return useQuery({
    queryKey: meKeys.zotero(),
    queryFn: async (): Promise<ZoteroIntegration | null> => {
      const result = await loadZoteroIntegration();
      if (!result.ok) throw result.error;
      return result.data;
    },
  });
}

async function askZotero(): Promise<ZoteroConnection> {
  const result = await testZoteroConnection();
  if (!result.ok) throw result.error;
  return result.data;
}

/** Zotero's own answer about the saved credentials, asked each time the settings open. */
export function useZoteroConnection(enabled: boolean) {
  return useQuery({
    queryKey: meKeys.zoteroConnection(),
    queryFn: askZotero,
    enabled,
    retry: false,
    // A save has just asked: what it brings on the page does not ask again.
    staleTime: 30_000,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
}

/** Saves, then asks Zotero, so the page never shows the one without the other. */
export function useSaveZoteroCredentials() {
  const queryClient = useQueryClient();
  return useMutation<void, Error, ZoteroCredentialsInput>({
    mutationFn: async (credentials) => {
      const result = await saveZoteroCredentials(credentials);
      if (!result.ok) throw result.error;
      // A failed check is the query's state, told by the page.
      await queryClient.prefetchQuery({queryKey: meKeys.zoteroConnection(), queryFn: askZotero, staleTime: 0, retry: false});
      await queryClient.invalidateQueries({queryKey: meKeys.zotero(), exact: true});
    },
  });
}

export function useDisconnectZotero() {
  const queryClient = useQueryClient();
  return useMutation<void, Error, void>({
    mutationFn: async () => {
      const result = await disconnectZotero();
      if (!result.ok) throw result.error;
    },
    onSuccess: () => {
      queryClient.setQueryData(meKeys.zotero(), null);
      queryClient.removeQueries({queryKey: meKeys.zoteroConnection()});
    },
  });
}
