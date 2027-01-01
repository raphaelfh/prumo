import type { RunViewResponse } from "@/hooks/runs/types";

/**
 * What comes after this person has finished an article, and who does it: they
 * publish it themselves (nobody else works or worked on it), they start
 * consensus, or a manager does.
 */
export type NextStep = "publish" | "consensus" | "manager";

/** From the server's word about the others on THIS article (`others`), which only whoever may start
 * consensus is told: null is everybody else, undefined is not read yet. */
export function nextStepFor(others: RunViewResponse["others"]): NextStep | null {
  if (others === undefined) return null;
  if (others === null) return "manager";
  return others === "none" ? "publish" : "consensus";
}
