/** TanStack Query keys for the Reporting section's own reads (the audit log). */
export const reportingKeys = {
  all: ['reporting'] as const,
  project: (projectId: string) => [...reportingKeys.all, 'project', projectId] as const,
  audit: (projectId: string, page: number) => [...reportingKeys.project(projectId), 'audit', page] as const,
};
