import {
  QueryClient,
  type DefaultOptions,
  type InvalidateOptions,
  type InvalidateQueryFilters,
  type QueryKey,
} from '@tanstack/react-query';

/** The app's query defaults, apart from the client so that a test can run under the same ones. */
export const queryDefaultOptions = {
  queries: {
    staleTime: 5 * 60 * 1000, // 5 minutes
    gcTime: 10 * 60 * 1000, // 10 minutes (formerly cacheTime)
    refetchOnWindowFocus: false,
    retry: 1,
    // Without a network a request is tried, fails and says so. TanStack's default holds it
    // back in silence: a page that loads for ever, a save that is sent some time later.
    networkMode: 'always',
    // 'always' turns this off by default: without it a failed read stays after the network returns.
    refetchOnReconnect: true,
  },
  mutations: {networkMode: 'always'},
} as const satisfies DefaultOptions;

/**
 * The app's client. TanStack's `invalidateQueries` reuses a first read that is
 * already on its way, so a write that ends meanwhile would leave the old list
 * on screen. Here that read is cancelled first, and the refetch replaces it.
 */
export class AppQueryClient extends QueryClient {
  override invalidateQueries<TTaggedQueryKey extends QueryKey = QueryKey>(
    filters?: InvalidateQueryFilters<TTaggedQueryKey>,
    options?: InvalidateOptions,
  ): Promise<void> {
    const refetchType = filters?.refetchType ?? filters?.type ?? 'active';
    if ((refetchType === 'active' || refetchType === 'all') && options?.cancelRefetch !== false) {
      this.getQueryCache()
        .findAll({...filters, type: 'active'})
        // Only what the refetch below starts again: it skips static queries, and a paused read has not been sent.
        .filter((query) => query.state.data === undefined && query.state.fetchStatus === 'fetching' && !query.isStatic())
        // Silent: no error shows, and whoever awaits the first read gets the new one.
        .forEach((query) => void query.cancel({silent: true}));
    }
    return super.invalidateQueries(filters, options);
  }
}
