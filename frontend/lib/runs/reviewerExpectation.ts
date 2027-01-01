import type { ProjectMemberSummary } from "@/hooks/hitl/useProjectMembers";

/**
 * Roles whose members are expected to extract — the denominator for the
 * "N of M reviewers" header. Viewers never extract; a pure consensus role only
 * arbitrates. Managers commonly extract, so they count.
 */
const EXPECTED_ROLES: ReadonlySet<string> = new Set(["reviewer", "manager"]);

/** Who chooses the final answers and publishes (the server's arbitrator roles). */
const SETTLING_ROLES: ReadonlySet<string> = new Set(["manager", "consensus"]);

/**
 * What comes after this person has finished an article, and who does it: they
 * publish it themselves (nobody else in the project can answer), they start
 * consensus, or a manager does. Read from the team, which everybody sees, and
 * never from who answered: that would tell a blind reviewer. Null while the
 * team is not read, and for somebody who cannot answer.
 */
export type NextStep = "publish" | "consensus" | "manager";

export function nextStepFor(
  members: readonly ProjectMemberSummary[] | undefined,
  userId: string | null | undefined,
): NextStep | null {
  const answering = (members ?? []).filter((member) => member.role !== "viewer");
  const own = answering.find((member) => member.user_id === userId);
  if (!own) return null;
  if (!SETTLING_ROLES.has(own.role)) return "manager";
  return answering.length === 1 ? "publish" : "consensus";
}

export function countExpectedReviewers(
  members: readonly ProjectMemberSummary[],
): number {
  return members.filter((mbr) => EXPECTED_ROLES.has(mbr.role)).length;
}
