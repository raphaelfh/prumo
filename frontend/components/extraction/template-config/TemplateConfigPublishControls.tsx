import { useState } from "react";
import { RotateCcw, UploadCloud } from "lucide-react";
import { toast } from "sonner";

import { TemplateConfigDiffSheet } from "@/components/extraction/template-config/TemplateConfigDiffSheet";
import { TemplateDiscardDialog } from "@/components/extraction/template-config/TemplateDiscardDialog";
import { TemplateVersionHistorySheet } from "@/components/extraction/template-config/TemplateVersionHistorySheet";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useTakeOverDraftLock } from "@/hooks/extraction/useTakeOverDraftLock";
import { useTemplateConfigStatus } from "@/hooks/extraction/useTemplateConfigStatus";
import { useTemplateInstruction } from "@/hooks/extraction/useTemplateInstruction";
import { t } from "@/lib/copy";
import { useTemplateSaving } from "@/stores/templateSaves";

import type { PublishBlocker } from "./publishBlockers";
import type { TemplateFocusTarget } from "./useTemplateFocus";

/**
 * The B-4 Draft chip + explicit Publish button (command-bar cluster),
 * plus the B-9c2 Discard button that rewinds the draft.
 *
 * Publish is disabled unless the status query POSITIVELY reports pending
 * changes, or one is on its way — loading and error states never enable a
 * publish.
 *
 * B-9b2b: this button OPENS the diff sheet rather than publishing. The
 * sheet owns the publish contract (the fingerprint of what was shown, the
 * per-item acknowledgements, the note) and both toasts, because publishing
 * from here meant the primary path never fetched a diff at all.
 *
 * B-9a adds the server-computed draft change count to the pending chip;
 * see the D9 note on `draftChangeCount` below for the null/zero rule.
 */

interface TemplateConfigPublishControlsProps {
  projectId: string;
  templateId: string;
  /** True while the read-only diff sheet is open. Owned by the editor, not
   * here: the grid panel — our sibling — has to close its own inspector
   * Sheet rather than let two modal sheets stack. */
  diffSheetOpen: boolean;
  onDiffSheetOpenChange: (open: boolean) => void;
  /** What has to be settled first; listed by the sheet. */
  blockers: readonly PublishBlocker[];
  onShowInGrid: (target: TemplateFocusTarget) => void;
}

export function TemplateConfigPublishControls({
  projectId,
  templateId,
  diffSheetOpen,
  onDiffSheetOpenChange,
  blockers,
  onShowInGrid,
}: TemplateConfigPublishControlsProps) {
  const { data: configStatus } = useTemplateConfigStatus(projectId, templateId);
  // D10 — the Discard confirm pane warns about the AI instruction only when
  // there IS one. TemplateInstructionControl mounts this same key alongside us,
  // so the two observers dedupe into one request.
  const { data: instruction } = useTemplateInstruction(projectId, templateId);
  const { takeOver, takingOver } = useTakeOverDraftLock(projectId, templateId);
  const [discardOpen, setDiscardOpen] = useState(false);
  // B-9e History. Local, unlike diffSheetOpen: the History sheet does
  // not collide with the grid's inspector — the editor hoists only the
  // sheet that does.
  const [historyOpen, setHistoryOpen] = useState(false);

  const saving = useTemplateSaving(templateId);
  const hasPendingChanges = configStatus?.has_pending_changes === true;
  // B-9a/D9: the count qualifies the chip only when it is a POSITIVE
  // integer. `null` (unreliable or absent baseline) and `0` (a no-op draft
  // — the 0048 triggers stamp the marker even when the snapshot is
  // identical) both fall back to the bare badge; "Draft · 0 changes" would
  // be nonsense. Publish is never coupled to the count: publishing clears
  // the marker in the zero case too.
  const rawCount = configStatus?.pending_change_count;
  const draftChangeCount =
    typeof rawCount === "number" && Number.isInteger(rawCount) && rawCount > 0
      ? rawCount
      : null;

  // D6 — the four-way Discard tooltip: a REASON when the button is off for
  // a knowable cause, otherwise the plain action description. A status that
  // has not answered yet therefore says what the button does rather than
  // inventing a reason — a loading spinner must not turn into a lie.
  const discardAvailable = configStatus?.discard_available === true;
  // A change on its way would land after the discard and open a new draft.
  const canDiscard = discardAvailable && hasPendingChanges && !saving;
  let discardReason:
    | "discardTooltipNothing"
    | "discardTooltipNeverPublished"
    | "discardTooltipBaselineTooOld"
    | null = null;
  if (configStatus != null) {
    if (!hasPendingChanges) {
      discardReason = "discardTooltipNothing";
    } else if (!discardAvailable) {
      discardReason =
        configStatus.active_version == null
          ? "discardTooltipNeverPublished"
          : "discardTooltipBaselineTooOld";
    }
  }
  const discardTooltip = t(
    "templateConfig",
    discardReason ?? "discardTooltipAction",
  );

  // B-9b2b: Publish no longer publishes. It opens the diff sheet, which
  // owns the contract — the fingerprint of what was shown, the per-item
  // acknowledgements and the note. Publishing straight from the command
  // bar meant the primary product path never fetched a diff at all, so
  // destructive changes shipped with nothing confirmed.
  const handlePublish = () => {
    // Messages sit where the sheet has its Publish button, and the sheet
    // itself lists what is not saved.
    toast.dismiss();
    onDiffSheetOpenChange(true);
  };

  // B-9f: someone ELSE holds the advisory lock. Rendered only when the
  // server says so — `is_draft_holder` is derived server-side, so the chip
  // never compares ids, and an UNATTRIBUTED draft (holder id null) shows
  // no owner and offers no takeover, because there is nobody to take it
  // from.
  const heldByOther =
    configStatus?.draft_holder_id != null &&
    configStatus.is_draft_holder !== true;

  // Researcher MCP (spec §6.2): the chip's agent-edit line. `configStatus`
  // is undefined while loading and on error, so the line hides along with
  // the chip in those states.
  const agentEdits =
    hasPendingChanges && configStatus?.has_agent_edits === true;
  const agentEditsText =
    configStatus?.agent_edit_token_name != null
      ? t("templateConfig", "draftAgentEditsBy").replace(
          "{{token}}",
          configStatus.agent_edit_token_name,
        )
      : t("templateConfig", "draftAgentEdits");
  const heldByText = t("templateConfig", "draftHeldBy").replace(
    "{{who}}",
    configStatus?.draft_holder_name ?? t("templateConfig", "historyUnknownAuthor"),
  );
  // Design review 11 P0: at <640px this cluster is the bar's own
  // horizontal-scroll track (TemplateConfigEditor.tsx:303-315), and it
  // has no scroll affordance — an annotation line that never folds pushes
  // Discard/Publish clean off-canvas with no visual cue that they still
  // exist. Same idiom as the section-count span (TemplateConfigEditor.tsx:320),
  // the first thing to fold when space runs out; the text stays reachable
  // below the fold threshold via the always-visible trigger's own tooltip
  // (the draft chip below, the Take-over button further down), never
  // dropped with no alternative.
  const annotationLineClassName =
    "hidden whitespace-nowrap text-[13px] text-muted-foreground @[52rem]/configbar:inline";

  let chip = null;
  if (hasPendingChanges) {
    // B-9b2a: the draft chip is now the diff sheet's trigger. It was a
    // bare Badge — no role, no accessible name, not reachable by keyboard
    // — so it becomes a real Button wearing the chip's look. The chip
    // content is NOT a nested <Badge>: Badge renders a <div>, and <button>
    // only admits phrasing content. The published-vN chip below stays a
    // Badge — it has no draft to explain.
    chip = (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className="border border-warning/50 font-semibold text-warning hover:text-warning"
            onClick={handlePublish}
          >
            {draftChangeCount == null
              ? t("extraction", "configUnpublishedChanges")
              : (draftChangeCount === 1
                  ? t("templateConfig", "draftChangeCountOne")
                  : t("templateConfig", "draftChangeCountOther")
                ).replace("{{n}}", String(draftChangeCount))}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          <div>{t("templateConfig", "diffTriggerTooltip")}</div>
          {/* Design review 11 P0: the always-visible chip's tooltip is
              where the agent-edit line stays reachable once the bar folds
              it away below @[52rem]/configbar. */}
          {agentEdits && <div>{agentEditsText}</div>}
        </TooltipContent>
      </Tooltip>
    );
  } else if (configStatus?.active_version != null) {
    // B-9e: the published-vN chip becomes the History trigger. It was a
    // bare Badge — no role, no accessible name, not keyboard-reachable —
    // so it becomes a real Button wearing the chip's look, exactly as the
    // draft chip did in B-9b2a. Badge renders a <div>, and <button> only
    // admits phrasing content, so the label is NOT a nested Badge.
    chip = (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            className="border border-border font-normal text-muted-foreground"
            onClick={() => setHistoryOpen(true)}
          >
            {t("extraction", "configPublishedVersion").replace(
              "{{n}}",
              String(configStatus.active_version),
            )}
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          {t("templateConfig", "historyTriggerTooltip")}
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <>
      {chip}
      {agentEdits && (
        <span className={annotationLineClassName}>{agentEditsText}</span>
      )}
      {heldByOther && (
        <>
          <span className={annotationLineClassName}>{heldByText}</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={takingOver}
                onClick={() => void takeOver()}
              >
                {t("templateConfig", "draftTakeOver")}
              </Button>
            </TooltipTrigger>
            <TooltipContent>
              {/* Design review 11 P0: this button never folds, so it is
                  where "who" stays reachable once the annotation line
                  above folds away below @[52rem]/configbar. */}
              <div>{heldByText}</div>
              <div>{t("templateConfig", "draftTakeOverTooltip")}</div>
            </TooltipContent>
          </Tooltip>
        </>
      )}
      <Tooltip>
        <TooltipTrigger asChild>
          {/* span keeps the tooltip alive while the button is disabled */}
          <span className="inline-flex">
            <Button
              variant="outline"
              size="sm"
              onClick={() => setDiscardOpen(true)}
              disabled={!canDiscard}
              aria-label={t("templateConfig", "discardButtonAria")}
            >
              {/* Last rung before the bar would overflow. The label folds,
                  never the control: `discardButtonAria` already names it and
                  its tooltip already explains WHY it is disabled, so the
                  meaning survives for keyboard and screen-reader users. */}
              <RotateCcw
                className="h-4 w-4 @[44rem]/configbar:mr-2"
                aria-hidden
              />
              <span className="sr-only @[44rem]/configbar:not-sr-only">
                {t("templateConfig", "discardButton")}
              </span>
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>{discardTooltip}</TooltipContent>
      </Tooltip>
      <Tooltip>
        <TooltipTrigger asChild>
          {/* span keeps the tooltip alive while the button is disabled */}
          <span className="inline-flex max-sm:sticky max-sm:right-0 max-sm:bg-card max-sm:pl-1">
            <Button
              size="sm"
              onClick={handlePublish}
              disabled={!hasPendingChanges && !saving}
              aria-label={t("extraction", "configPublishTooltip")}
            >
              {/* The LAST rung, below Discard's. On a phone the bar scrolls
                  and Publish stays at its right edge, always whole. */}
              <UploadCloud
                className="h-4 w-4 @[28rem]/configbar:mr-2"
                aria-hidden
              />
              <span className="sr-only @[28rem]/configbar:not-sr-only">
                {t("extraction", "configPublishButton")}
              </span>
            </Button>
          </span>
        </TooltipTrigger>
        <TooltipContent>
          {t("extraction", "configPublishTooltip")}
        </TooltipContent>
      </Tooltip>
      {/* D4 — mounted per open (portalled, so it adds nothing to the
          command-bar cluster): the phase and every server payload die with
          the dialog, and the next open starts on `confirm`. */}
      {discardOpen && (
        <TemplateDiscardDialog
          projectId={projectId}
          templateId={templateId}
          activeVersion={configStatus?.active_version ?? null}
          draftChangeCount={draftChangeCount}
          instructionPresent={
            (instruction?.llm_template_instruction ?? "").trim() !== ""
          }
          onClose={() => setDiscardOpen(false)}
        />
      )}
      {/* Mounted per open, same as the Discard dialog: the diff read dies
          with the sheet, so the next open asks the server again. */}
      {/* Mounted per open, same as the sheets above: the timeline dies
          with the sheet, so the next open asks the server again. */}
      {historyOpen && (
        <TemplateVersionHistorySheet
          projectId={projectId}
          templateId={templateId}
          onClose={() => setHistoryOpen(false)}
        />
      )}
      {diffSheetOpen && (
        <TemplateConfigDiffSheet
          projectId={projectId}
          templateId={templateId}
          blockers={blockers}
          onShowInGrid={onShowInGrid}
          onClose={() => onDiffSheetOpenChange(false)}
        />
      )}
    </>
  );
}
