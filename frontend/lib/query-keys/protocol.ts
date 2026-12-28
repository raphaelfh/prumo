/** Keys for the protocol page: the read the form stands on, and the history. */
export const protocolKeys = {
  all: ['protocol'] as const,
  project: (projectId: string) => [...protocolKeys.all, 'project', projectId] as const,
  document: (projectId: string) => [...protocolKeys.project(projectId), 'document'] as const,
  draft: (projectId: string) => [...protocolKeys.project(projectId), 'draft'] as const,
  versions: (projectId: string) => [...protocolKeys.project(projectId), 'versions'] as const,
  version: (projectId: string, number: number) => [...protocolKeys.versions(projectId), number] as const,
  /** Every read of the query the protocol holds. */
  searchQueries: (projectId: string) => [...protocolKeys.project(projectId), 'search-query'] as const,
  /** Of one protocol and one version of the strategy; `null` before the first save. */
  searchQuery: (projectId: string, baseVersion: number, strategyVersion: number | null) =>
    [...protocolKeys.searchQueries(projectId), baseVersion, strategyVersion] as const,
  /** What Sources reads of it, whatever the versions. */
  sourcesQuery: (projectId: string) => [...protocolKeys.searchQueries(projectId), 'sources'] as const,
} as const;
