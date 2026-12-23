/** Keys for the protocol page: the read the form stands on, and the history. */
export const protocolKeys = {
  all: ['protocol'] as const,
  project: (projectId: string) => [...protocolKeys.all, 'project', projectId] as const,
  document: (projectId: string) => [...protocolKeys.project(projectId), 'document'] as const,
  draft: (projectId: string) => [...protocolKeys.project(projectId), 'draft'] as const,
  versions: (projectId: string) => [...protocolKeys.project(projectId), 'versions'] as const,
  version: (projectId: string, number: number) => [...protocolKeys.versions(projectId), number] as const,
} as const;
