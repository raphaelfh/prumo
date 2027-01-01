/**
 * Quality-assessment domain accordion.
 *
 * Inspired by `extraction/SectionAccordion`, but stripped of multi-instance,
 * AI-suggestion, and section-extraction concerns that don't apply to QA
 * (PROBAST/QUADAS-2 are 1:1 per article × domain, with closed-set answers
 * and no LLM proposal pipeline at this stage).
 *
 * Renders one entity_type (domain) as a shadcn Accordion item. Signaling
 * questions render via the existing `FieldInput` component; the domain-level
 * JUDGMENT fields are highlighted as a summary card below the questions.
 *
 * A judgment is detected by its answer set (`isJudgmentField`: a select whose
 * allowed values are all risk labels), not by field name. PROBAST+AI's
 * development part judges "Quality" rather than risk of bias, so the previous
 * name allowlist would have rendered its four domain judgments as ordinary
 * signaling rows.
 */

import { ShieldAlert } from "lucide-react";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { DerivedDefaultChip } from "@/components/assessment/DerivedDefaultChip";
import { toneFor } from "@/components/assessment/OverallJudgmentBanner";
import { isJudgmentOutOfScope } from "@/lib/qa/derivedInputState";
import { FieldInput } from "@/components/extraction/FieldInput";
import { MarkNotReported } from "@/components/extraction/MarkNotReported";
import { useSectionOpen } from "@/components/runs/SectionOpenContext";
import { useRunEditability } from "@/components/runs/RunEditabilityContext";
import { isJudgmentField, isSignalingSelect } from "@/lib/extraction/judgmentFields";
import { cn } from "@/lib/utils";
import { qa } from "@/lib/copy/qa";
import { SectionAIExtractButton } from "@/components/extraction/ai/shared/SectionAIExtractButton";
import {
  ReviewerAvatarStack,
  type ReviewerAvatarEntry,
} from "@/components/runs/ReviewerAvatarStack";
import type { QADomain } from "@/types/qa";
import {
  type AISuggestion,
  type AISuggestionHistoryItem,
} from "@/types/ai-extraction";
import type { components } from "@/types/api/schema";
import type { RunViewResponse } from "@/hooks/runs/types";
import { aiNotRunOn } from "@/lib/runs/aiCoverage";
import { coordKey } from "@/lib/runs/coord";
import { reviewerName } from "@/lib/runs/reviewerName";

type RunViewDerivedJudgment = components["schemas"]["RunViewDerivedJudgment"];

interface QASectionAccordionProps {
  domain: QADomain;
  values: Record<string, unknown>;
  onValueChange: (fieldId: string, value: unknown) => void;
  projectId: string;
  /** Article + active project template + run id — for the per-domain AI extract. */
  articleId: string;
  templateId: string;
  runId?: string | null;
  /** The page's project-role gate for the per-domain AI button. */
  canRunAI: boolean;
  onExtractionComplete?: (runId?: string) => void | Promise<void>;
  defaultOpen?: boolean;
  /**
   * Real instance id for this domain — REQUIRED: the suggestion key and
   * every value write use the run's instance id, and the QA page (the
   * sole caller) always resolves it from ``session.instancesByEntityType``
   * and skips domains without one. The old synthetic ``entityType.id``
   * fallback was a doomed-write footgun and is deleted (spec 2026-08-22,
   * simplicity pass).
   */
  instanceId: string;
  /**
   * The run view's computed judgments. Entries with a ``target_field_id``
   * matching a judgment field of THIS domain render the derived-default
   * recommendation card (chip + Apply, plus the server's
   * `rationale_required` requirement when the stored judgment overrides
   * that default unsaid — rendered, never recomputed); entries
   * with a ``summary_field_id`` matching a field here render the computed
   * overall beside that Step-4 summary box. The union of
   * target/rationale/summary ids is the assessor-owned (LLM-excluded) set —
   * a section made entirely of those fields hides its AI extract button.
   * Absent/empty (v1 clones, classic templates): everything renders as
   * before.
   */
  derivedJudgments?: RunViewDerivedJudgment[];
  /**
   * Display hint from ``assessment_scope.study_type``: this part of the
   * form does not apply to the classified study type. Never gates input.
   */
  outOfScope?: boolean;
  /**
   * AI suggestions keyed by `coordKey`. When a key
   * matches a rendered field, ``FieldInput`` shows the suggestion badge
   * + popover. The accordion does not own the suggestions state — the
   * page passes it down already shaped.
   */
  aiSuggestions?: Record<string, AISuggestion>;
  /** The run's proposals: what tells a question the AI was not asked. */
  proposals?: RunViewResponse["proposals"];
  onAcceptAI?: (instanceId: string, fieldId: string) => Promise<void> | void;
  onRejectAI?: (instanceId: string, fieldId: string) => Promise<void> | void;
  selectSuggestion?: (
    instanceId: string,
    fieldId: string,
    proposalRecordId: string,
    value: unknown,
    confidence: number,
  ) => Promise<void> | void;
  getSuggestionsHistory?: (
    instanceId: string,
    fieldId: string,
  ) => Promise<AISuggestionHistoryItem[]>;
  /**
   * Display profiles + activity per (instance, field) within this
   * domain. When provided, the accordion header surfaces a stacked
   * avatar of reviewers who have written at least one decision in any
   * field of the domain, and each FieldInput row shows a small stack
   * of the reviewers active on that specific field. Coordinates are keyed
   * off the top-level ``instanceId`` prop — the same instance the value
   * writes use — so the two can never name different instances.
   */
  reviewerActivity?: {
    decisionsByCoord: Map<string, { reviewer_id: string }[]>;
    labelById: Record<string, string>;
    avatarById: Record<string, string | null>;
  };
}

export function QASectionAccordion({
  domain,
  values,
  onValueChange,
  projectId,
  articleId,
  templateId,
  runId,
  canRunAI,
  onExtractionComplete,
  defaultOpen = false,
  reviewerActivity,
  instanceId,
  aiSuggestions,
  proposals,
  onAcceptAI,
  onRejectAI,
  selectSuggestion,
  getSuggestionsHistory,
  derivedJudgments,
  outOfScope = false,
}: QASectionAccordionProps) {
  const { entityType, fields } = domain;

  // Spec-declared pairings (empty maps for v1 clones / classic templates,
  // which keeps every partition below byte-identical to the old behavior).
  const entries = derivedJudgments ?? [];
  const entryByTargetId = new Map(
    entries.filter((d) => d.target_field_id != null).map((d) => [d.target_field_id, d]),
  );
  const entryBySummaryId = new Map(
    entries.filter((d) => d.summary_field_id != null).map((d) => [d.summary_field_id, d]),
  );
  const rationaleFieldIds = new Set(
    entries.map((d) => d.rationale_field_id).filter((id): id is string => id != null),
  );
  const summary = fields.filter((f) => isJudgmentField(f));
  // Judgment-vocabulary judgments WITHOUT a recommendation entry
  // (applicability; every v1/classic judgment) pull their name-paired
  // ``<name>_rationale`` sibling into the judgment card too, so the pair
  // never reads disconnected. Display-only convention: templates without
  // such siblings (v1, classics) are unaffected.
  const pairedRationaleByJudgmentId = new Map(
    summary
      .filter((f) => !entryByTargetId.has(f.id))
      .map((f) => [f.id, fields.find((s) => s.name === `${f.name}_rationale`)] as const)
      .filter((pair): pair is [string, QADomain["fields"][number]] => pair[1] != null),
  );
  const pairedRationaleIds = new Set(
    [...pairedRationaleByJudgmentId.values()].map((r) => r.id),
  );

  // Judgment-linked rationales render INSIDE their judgment card, never in
  // the signaling list; everything else keeps the judgment/signaling split.
  const signaling = fields.filter(
    (f) =>
      !isJudgmentField(f) &&
      !rationaleFieldIds.has(f.id) &&
      !pairedRationaleIds.has(f.id),
  );
  // The header badge counts actual signaling QUESTIONS — selects in the
  // instrument's answer vocabulary — never free-text boxes and never a
  // classification select like ``study_type``.
  const signalingQuestionCount = signaling.filter(isSignalingSelect).length;
  // Scope-like sections (no signaling questions, no judgments) drop the
  // warning icon too: nothing in them is a risk assessment.
  const sectionAssesses = signalingQuestionCount > 0 || summary.length > 0;
  // Every field is assessor-owned (LLM-excluded) — the union of the three
  // pointer maps above, tested directly rather than materialised into a
  // fourth Set that nothing else reads.
  const allFieldsExcluded =
    fields.length > 0 &&
    fields.every(
      (f) =>
        entryByTargetId.has(f.id) ||
        rationaleFieldIds.has(f.id) ||
        entryBySummaryId.has(f.id),
    );

  // Read-only surfaces (finalized runs, viewer role): every input is
  // disabled, so Apply must be too — otherwise it silently mutates the
  // displayed values of a published record with nothing persisting.
  const { readOnly } = useRunEditability();

  const sectionLabel = entityType.label || entityType.name;
  const itemValue = `qa-domain-${entityType.id}`;
  const [open, setOpen] = useSectionOpen(entityType.id, defaultOpen);

  // Build a per-field avatar map so each FieldInput row shows just the
  // reviewers that touched THAT field. Fall back to the empty stack
  // (renders nothing) when no activity data was provided.
  function fieldStack(fieldId: string): ReviewerAvatarEntry[] {
    if (!reviewerActivity) return [];
    const decisions = reviewerActivity.decisionsByCoord.get(coordKey(instanceId, fieldId)) ?? [];
    const seen = new Set<string>();
    const stack: ReviewerAvatarEntry[] = [];
    for (const d of decisions) {
      if (seen.has(d.reviewer_id)) continue;
      seen.add(d.reviewer_id);
      stack.push({
        id: d.reviewer_id,
        name: reviewerName(reviewerActivity.labelById, d.reviewer_id),
        avatarUrl: reviewerActivity.avatarById[d.reviewer_id] ?? null,
      });
    }
    return stack;
  }

  // Domain-level: union of everyone who touched any field of this
  // domain. Render in the accordion trigger so users can scan
  // participation without expanding.
  const domainStack: ReviewerAvatarEntry[] = (() => {
    if (!reviewerActivity) return [];
    const seen = new Set<string>();
    const stack: ReviewerAvatarEntry[] = [];
    for (const f of fields) {
      for (const d of fieldStack(f.id)) {
        if (seen.has(d.id)) continue;
        seen.add(d.id);
        stack.push(d);
      }
    }
    return stack;
  })();

  // One shared FieldInput wiring for every row (plain render helpers, not
  // nested components — the React Compiler memoizes the enclosing component).
  // Assessor-owned fields (the recommendation card) render without the AI
  // affordances: the backend never creates suggestions for them.
  function renderFieldInput(
    field: QADomain["fields"][number],
    opts: {
      withAi?: boolean;
      onChange?: (v: unknown) => void;
      value?: unknown;
    } = {},
  ) {
    const { withAi = true, onChange } = opts;
    const value = "value" in opts ? opts.value : values[field.id];
    const aiSuggestion = withAi
      ? aiSuggestions?.[coordKey(instanceId, field.id)]
      : undefined;
    return (
      <FieldInput
        field={field}
        instanceId={instanceId}
        value={value}
        onChange={onChange ?? ((v) => onValueChange(field.id, v))}
        projectId={projectId}
        aiSuggestion={aiSuggestion}
        aiNotRun={withAi && aiNotRunOn(proposals, { instanceId, fieldId: field.id })}
        onAcceptAI={
          withAi && onAcceptAI ? () => onAcceptAI(instanceId, field.id) : undefined
        }
        onRejectAI={
          withAi && onRejectAI ? () => onRejectAI(instanceId, field.id) : undefined
        }
        selectSuggestion={withAi ? selectSuggestion : undefined}
        getSuggestionsHistory={withAi ? getSuggestionsHistory : undefined}
        articleId={articleId}
      />
    );
  }

  function renderAvatars(field: QADomain["fields"][number]) {
    const stack = fieldStack(field.id);
    if (stack.length === 0) return null;
    return (
      <div className="mt-1 flex justify-end">
        <ReviewerAvatarStack
          reviewers={stack}
          sizeClass="size-5"
          testId={`qa-field-avatars-${field.name}`}
        />
      </div>
    );
  }

  return (
    <Accordion
      type="single"
      collapsible
      value={open ? itemValue : ""}
      onValueChange={(value) => setOpen(value === itemValue)}
      data-testid={`qa-domain-${entityType.name}`}
      data-section-id={entityType.id}
    >
      <AccordionItem
        value={itemValue}
        className="rounded-md border bg-card mb-3"
      >
        <div className="flex items-center gap-1 pr-2">
          {/* Takes what is left, so the AI button stays on screen on a phone. */}
          <div className="min-w-0 flex-1">
            <AccordionTrigger className="min-w-0 flex-1 px-4 py-3 hover:no-underline">
              <div className="flex min-w-0 flex-1 items-center justify-between gap-3 text-left">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  {sectionAssesses ? (
                    <ShieldAlert
                      className="h-4 w-4 shrink-0 text-muted-foreground"
                      data-testid={`qa-section-risk-icon-${entityType.name}`}
                    />
                  ) : null}
                  <span
                    className={cn(
                      "min-w-0 text-sm font-semibold",
                      outOfScope && "text-muted-foreground",
                    )}
                  >
                    {sectionLabel}
                  </span>
                  {signalingQuestionCount > 0 ? (
                    <Badge variant="secondary" className="text-[10px]">
                      {signalingQuestionCount} signaling{" "}
                      {signalingQuestionCount === 1 ? "question" : "questions"}
                    </Badge>
                  ) : null}
                  {outOfScope ? (
                    <Badge
                      variant="outline"
                      className="text-[10px] text-muted-foreground"
                      data-testid={`qa-out-of-scope-${entityType.name}`}
                    >
                      {qa.outOfScopeBadge}
                    </Badge>
                  ) : null}
                </div>
                {domainStack.length > 0 ? (
                  <ReviewerAvatarStack
                    reviewers={domainStack}
                    sizeClass="size-5"
                    testId={`qa-domain-avatars-${entityType.name}`}
                  />
                ) : null}
              </div>
            </AccordionTrigger>
          </div>
          {/* Per-domain AI extract — shared with the data-extraction screen.
              Hidden when every field is assessor-owned (LLM-excluded): the
              backend would skip the call, so the button would be a dead
              affordance (the ``overall_judgement`` section). An out-of-scope
              section keeps it: the AI fills the whole instrument, and the badge
              says the value does not count. */}
          {!allFieldsExcluded ? (
            <SectionAIExtractButton
              projectId={projectId}
              articleId={articleId}
              templateId={templateId}
              entityTypeId={entityType.id}
              entityLabel={sectionLabel}
              runId={runId}
              canRunAI={canRunAI}
              onExtractionComplete={onExtractionComplete}
            />
          ) : null}
        </div>
        <AccordionContent className="px-4 pb-4 pt-0">
          {entityType.description ? (
            <p className="mb-3 text-xs text-muted-foreground">
              {entityType.description}
            </p>
          ) : null}

          {signaling.length > 0 ? (
            <div className="divide-y">
              {signaling.map((field) => {
                const summaryEntry = entryBySummaryId.get(field.id);
                return (
                  <div
                    key={field.id}
                    className="py-1"
                    data-testid={`qa-field-row-${field.name}`}
                  >
                    {summaryEntry ? (
                      <div className="mb-1 flex items-center gap-2">
                        <span className="text-[11px] text-muted-foreground">
                          {summaryEntry.label}
                        </span>
                        <Badge
                          variant="outline"
                          className={cn(
                            "gap-1 font-normal",
                            toneFor(summaryEntry.value ?? null),
                          )}
                          data-testid={`qa-summary-overall-${summaryEntry.id}`}
                        >
                          {summaryEntry.value ??
                            (isJudgmentOutOfScope(summaryEntry.inputs)
                              ? qa.outOfScopeValue
                              : qa.overallIncomplete)}
                        </Badge>
                      </div>
                    ) : null}
                    {renderFieldInput(field)}
                    {renderAvatars(field)}
                  </div>
                );
              })}
            </div>
          ) : null}

          <MarkNotReported
            sectionLabel={sectionLabel}
            // Questions only: a judgment, its rationale and a computed summary
            // are the assessor's own words, which no article reports.
            questions={signaling
              .filter((field) => !entryBySummaryId.has(field.id))
              .map((field) => ({ instanceId, fieldId: field.id, field, value: values[field.id] }))}
            suggestions={aiSuggestions}
            onMark={(_instanceId, fieldId, value) => onValueChange(fieldId, value)}
          />

          {summary.length > 0 ? (
            <div
              className="mt-4 rounded-md border border-warning/30 bg-warning/10 p-3"
              data-testid={`qa-domain-summary-${entityType.name}`}
            >
              <p className="mb-2 text-xs font-medium uppercase tracking-wide text-warning">
                {qa.domainJudgmentCardTitle}
              </p>
              <div className="divide-y">
                {summary.map((field) => {
                  const entry = entryByTargetId.get(field.id);

                  if (!entry) {
                    // No recommendation (applicability, v1 clones, classic
                    // templates): the plain editable judgment row, with its
                    // name-paired rationale (when one exists) rendered right
                    // below it — both keep the full AI suggestion flow.
                    const pairedRationale = pairedRationaleByJudgmentId.get(
                      field.id,
                    );
                    return (
                      <div key={field.id} className="py-1">
                        {renderFieldInput(field)}
                        {pairedRationale ? (
                          <div
                            className="mt-1"
                            data-testid={`qa-paired-rationale-${field.name}`}
                          >
                            {renderFieldInput(pairedRationale)}
                          </div>
                        ) : null}
                        {renderAvatars(field)}
                      </div>
                    );
                  }

                  // Recommendation card (spec §6): derived-default chip +
                  // Apply, the assessor's judgment input, the requirement when
                  // that judgment overrides the default unsaid, and the paired
                  // rationale — one block, no AI affordances (these fields
                  // never receive suggestions).
                  const rationaleField = fields.find(
                    (f) => f.id === entry.rationale_field_id,
                  );
                  return (
                    <div
                      key={field.id}
                      className="py-2"
                      data-testid={`qa-judgment-card-${field.id}`}
                    >
                      <DerivedDefaultChip
                        judgment={entry}
                        disabled={readOnly}
                        onApply={(v) => onValueChange(field.id, v)}
                      />
                      {renderFieldInput(field, { withAi: false })}
                      {/* The SERVER's verdict, not a local one: the same rule
                          that refuses the finalize. It is a property of the
                          stored state, so it covers a pick just made, one
                          hydrated from an earlier session, one written by a
                          disposition marker, and a rationale deleted after the
                          fact — none of which a pick-time gate could see. */}
                      {entry.rationale_required && !readOnly ? (
                        <p
                          className="mt-1 rounded-sm border border-warning/40 bg-warning/10 px-2 py-1 text-[11px] text-warning"
                          data-testid={`qa-divergence-${field.id}`}
                        >
                          {qa.divergenceNeedsRationale}
                        </p>
                      ) : null}
                      {rationaleField ? (
                        <div className="mt-1">
                          {renderFieldInput(rationaleField, { withAi: false })}
                        </div>
                      ) : null}
                      {renderAvatars(field)}
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </AccordionContent>
      </AccordionItem>
    </Accordion>
  );
}
