/**
 * TanStack Query key factory for project-scoped queries.
 * See `./README.md` for the convention; do not inline `queryKey: ['projects', ...]`
 * at call sites.
 */
export const projectKeys = {
  all: ['projects'] as const,
  list: (filters?: Record<string, unknown>) =>
    [...projectKeys.all, 'list', filters ?? null] as const,
  detail: (projectId: string) =>
    [...projectKeys.all, 'detail', projectId] as const,
  members: (projectId: string) =>
    [...projectKeys.all, 'members', projectId] as const,
  /** Under `members`: a change of the team reads the role again with it. */
  memberRole: (projectId: string, userId: string) =>
    [...projectKeys.members(projectId), 'role', userId] as const,
  invitations: (projectId: string) =>
    [...projectKeys.all, 'invitations', projectId] as const,
  templates: (projectId: string) =>
    [...projectKeys.all, 'templates', projectId] as const,
  hitlConfig: (projectId: string) =>
    [...projectKeys.all, 'hitl-config', projectId] as const,
  llmEngine: (projectId: string) =>
    [...projectKeys.all, 'llm-engine', projectId] as const,
  connections: (projectId: string) =>
    [...projectKeys.all, 'connections', projectId] as const,
  aiPolicy: (projectId: string) =>
    [...projectKeys.all, 'ai-policy', projectId] as const,
} as const;
