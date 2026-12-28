/**
 * The role `useProjectMemberRole` answers, for a suite and its helper to share:
 * `vi.mock('@/hooks/useProjectMemberRole', async () => (await import('@/test/helpers/memberRole')).memberRoleMock)`
 */
export const role = {isManager: false};
export const memberRoleMock = {useProjectMemberRole: () => role};
