/** The compare table over real consensus drafts, which the lifecycle hook holds for it on the page. */
import type { ComponentProps } from "react";

import { RunReviewerComparison, type ComparisonResolution } from "@/components/runs/RunReviewerComparison";
import { useConsensusDrafts } from "@/hooks/runs/useConsensusDrafts";

export type Resolution = Omit<ComparisonResolution, "drafts">;

export function ComparisonWithDrafts({
  resolution,
  ...props
}: Omit<ComponentProps<typeof RunReviewerComparison>, "resolution"> & { resolution?: Resolution }) {
  const drafts = useConsensusDrafts();
  return <RunReviewerComparison {...props} resolution={resolution && { ...resolution, drafts }} />;
}
