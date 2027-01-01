/**
 * Shared HITL status badges + reopen affordance.
 *
 * Both `ExtractionFullScreen` and `QualityAssessmentFullScreen` had
 * grown their own copies of the same badge cluster (Published,
 * Revision) plus a "Reopen" button. This component
 * collapses those into a single primitive parameterized by `kind` so
 * the two pages stay visually + behaviorally aligned.
 *
 * The `kind` prop only changes the `data-testid` prefixes so existing
 * E2E tests (`qa-revision-badge`, `extraction-revision-badge`, …)
 * keep matching without renaming. The visual treatment is identical
 * across kinds — divergence here would be a regression, not a feature.
 */

import { CheckCircle2, CopyX, Lock, RotateCcw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { KeepAllPublished } from "@/components/runs/PublishedBefore";
import type { RunViewResponse } from "@/hooks/runs/types";
import { t } from "@/lib/copy";

type HITLBadgeKind = "extraction" | "qa";

interface HITLStatusBadgesProps {
  kind: HITLBadgeKind;
  /** Show the green "Published" badge — typically `run.stage === 'finalized'`. */
  finalized: boolean;
  /** When set, render the blue "Revision" badge with the parent ref. */
  parentRunId?: string | null;
}

interface HITLReopenButtonProps {
  kind: HITLBadgeKind;
  visible: boolean;
  onClick: () => void;
  disabled?: boolean;
  reopening: boolean;
}

function HITLStatusBadges({
  kind,
  finalized,
  parentRunId,
}: HITLStatusBadgesProps) {
  return (
    <>
      {finalized ? (
        <Badge
          variant="outline"
          className="border-success/30 bg-success/10 text-success"
          data-testid={`${kind}-finalized-badge`}
        >
          <CheckCircle2 className="mr-1 h-3 w-3" />
          {t("runs", "stageFinalized")}
        </Badge>
      ) : null}
      {parentRunId ? (
        <Badge
          variant="outline"
          className="border-info/30 bg-info/10 text-info"
          data-testid={`${kind}-revision-badge`}
          title={t("runs", "statusRevisionNote")}
        >
          <RotateCcw className="mr-1 h-3 w-3" />
          {t("runs", "revision")}
        </Badge>
      ) : null}
    </>
  );
}

function HITLReopenButton({
  kind,
  visible,
  onClick,
  disabled = false,
  reopening,
}: HITLReopenButtonProps) {
  if (!visible) return null;
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={onClick}
      disabled={disabled || reopening}
      data-testid={`${kind}-reopen-button`}
    >
      <RotateCcw className="mr-1 h-3 w-3" />
      {reopening ? t("runs", "reopening") : t("runs", "reopenForRevision")}
    </Button>
  );
}

interface HITLPublishedBannerProps {
  kind: HITLBadgeKind;
  finalized: boolean;
  /** The server would accept a reopen from this caller (a viewer's it refuses). */
  canReopen: boolean;
  parentRunId?: string | null;
  onReopen: () => void;
  reopening: boolean;
  /** Consensus runs and this caller does not settle it: their answers are locked. */
  lockedByConsensus: boolean;
  removed: RunViewResponse["removed_duplicate"];
  onGoToArticle: (articleId: string) => void;
}

/**
 * Sub-header banner between RunHeader and the panels: status badges plus what
 * the state means for this person. Published: read-only, with an inline Reopen
 * button for who may (spec 2026-07-02 D4). Reopened: the published values can
 * be kept at once. In consensus: why a reviewer's answers are locked. Removed
 * as a duplicate: what becomes of the answers, and where the review goes on.
 */
export function HITLPublishedBanner({
  kind,
  finalized,
  canReopen,
  parentRunId,
  onReopen,
  reopening,
  lockedByConsensus,
  removed,
  onGoToArticle,
}: HITLPublishedBannerProps) {
  if (!finalized && !parentRunId && !lockedByConsensus && !removed) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2 text-xs">
      <HITLStatusBadges kind={kind} finalized={finalized} parentRunId={parentRunId} />
      {removed && (
        <div className="flex min-w-0 items-start gap-1.5 text-foreground" data-testid={`${kind}-removed-notice`}>
          <CopyX className="mt-0.5 h-3 w-3 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          <p className="min-w-0">
            {removed.takes_answers ? t("runs", "removedKeepsAnswers") : t("extraction", "errors_articleRemoved")}{" "}
            {t("runs", "removedGoOn")}{" "}
            <button
              type="button"
              className="rounded text-left underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring"
              onClick={() => onGoToArticle(removed.kept_article_id)}
            >
              {removed.kept_title || t("runs", "untitledArticle")}
            </button>
          </p>
        </div>
      )}
      {lockedByConsensus && (
        <p className="flex min-w-0 items-start gap-1.5 text-muted-foreground" data-testid={`${kind}-locked-notice`}>
          <Lock className="mt-0.5 h-3 w-3 shrink-0" strokeWidth={1.5} aria-hidden="true" />
          {t("runs", kind === "qa" ? "lockedByConsensusAssessment" : "lockedByConsensusExtraction")}
        </p>
      )}
      {!finalized && <KeepAllPublished />}
      {finalized && (
        <>
          <span className="text-muted-foreground">
            {t("runs", canReopen ? "stageExplainFinalized" : "stageExplainFinalizedViewer")}
          </span>
          <HITLReopenButton
            kind={kind}
            visible={canReopen}
            onClick={onReopen}
            reopening={reopening}
          />
        </>
      )}
    </div>
  );
}
