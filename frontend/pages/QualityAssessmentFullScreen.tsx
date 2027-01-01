/**
 * Quality Assessment full-screen page (PROBAST / QUADAS-2 / future tools):
 * the assessment residue of the shared run screen. The lifecycle (stage
 * commands, consensus, reveal, reopen, compare) is `useRunLifecycleScreen`
 * and the chrome is `RunScreenShell` — the same staged flow as extraction
 * (ADR-0018). This page owns what only QA has:
 *
 * 1. Open (or resume) a session via `POST /api/v1/hitl/sessions` with
 *    `kind=quality_assessment` — clones the global QA template into the
 *    project, ensures one instance per domain for the article, and parks a
 *    Run in `extract`.
 * 2. Render the cloned template tree as domain accordions (entity_types +
 *    fields use the cloned ids, so writes coordinate-cohere with the Run).
 * 3. Values — hydration by stage, autosave, the one accept path — are
 *    `useRunValues`, the same module extraction uses.
 */

import { useRef } from "react";
import { useParams } from "react-router";
import { RunFormSkeleton } from "@/components/runs/RunScreenSkeleton";

import { OverallJudgmentBanner } from "@/components/assessment/OverallJudgmentBanner";
import { QASectionAccordion } from "@/components/assessment/QASectionAccordion";
import { RunScreenShell } from "@/components/runs/RunScreenShell";
import { QAFoundNothing } from "@/components/assessment/QAFoundNothing";
import { SectionNavLayout, type SectionNavHandle } from "@/components/runs/SectionNavLayout";
import {
  RunReviewerComparison,
  type ComparisonEntityType,
  type ComparisonInstance,
} from "@/components/runs/RunReviewerComparison";
import { Badge } from "@/components/ui/badge";
import { useQASectionNav } from "@/hooks/qa/useQASectionNav";
import { useProjectQATemplate } from "@/hooks/qa/useProjectQATemplate";
import { useQATemplateResolution } from "@/hooks/qa/useQATemplateResolution";
import { useQAAssessmentSession } from "@/hooks/qa/useQAAssessmentSession";
import { useAISuggestions } from "@/hooks/extraction/ai/useAISuggestions";
import { useRunAIExtraction } from "@/hooks/extraction/ai/useRunAIExtraction";
import { useRefetchOnSave } from "@/hooks/runs";
import { useRunReader } from "@/hooks/runs/useRunReader";
import {
  useRunLifecycleScreen,
  useRunView,
  useRunWorklist,
} from "@/hooks/runs/useRunLifecycleScreen";
import { useRunValues } from "@/hooks/runs/useRunValues";
import { useCurrentUser } from "@/hooks/useCurrentUser";
import { useProjectMemberRole } from "@/hooks/useProjectMemberRole";
import { useComparisonPermissions } from "@/hooks/shared/useComparisonPermissions";
import { countActionableSuggestions } from "@/lib/ai-extraction/suggestionUtils";
import { t } from "@/lib/copy";
import { withReviewDecisionStatus } from "@/lib/extraction/proposalDecisionState";
import { rationaleGapCoords } from "@/lib/qa/rationaleGaps";
import { outOfScopeSectionsOnForm } from "@/lib/qa/studyTypeScope";
import { coordKey } from "@/lib/runs/coord";
import { isRunEditable, mayAnswer } from "@/lib/runs/editability";
import { noFormText } from "@/lib/runs/openFailure";
import { runAnswers } from "@/lib/runs/requiredCoords";
import { firstPendingInstanceId } from "@/lib/runs/suggestionLocate";

export default function QualityAssessmentFullScreen() {
  const { projectId, articleId, templateId } = useParams<{
    projectId: string;
    articleId: string;
    templateId: string;
  }>();

  // The ``:templateId`` segment names the project's QA template or a
  // catalogue one; the session-open request takes each in its own field.
  const { resolution: resolvedTemplate } = useQATemplateResolution(projectId, templateId);

  const {
    session,
    loading: sessionLoading,
    error: sessionError,
    noForm,
    refetch: refetchSession,
  } = useQAAssessmentSession({
    projectId,
    articleId,
    globalTemplateId:
      resolvedTemplate?.kind === "global" ? resolvedTemplate.id : undefined,
    projectTemplateId:
      resolvedTemplate?.kind === "project" ? resolvedTemplate.id : undefined,
    enabled: resolvedTemplate?.kind === "global"
      || resolvedTemplate?.kind === "project",
  });

  const {
    template,
    domains,
    loading: templateLoading,
    error: templateError,
  } = useProjectQATemplate({
    projectTemplateId: session?.projectTemplateId,
    enabled: !!session,
  });

  const { data: runDetail, refetch: refetchRun } = useRunView(session?.runId);

  // The one AI kickoff gate, computed here and threaded down: hidden while
  // the role loads, when no membership was found, and for whoever may not answer.
  const { role, loading: roleLoading } = useProjectMemberRole(projectId ?? "");
  const canRunAI = !roleLoading && role !== null && mayAnswer(runDetail, role);

  // The :templateId segment is carried through verbatim — it may name either
  // a project or a global template, so reconstructing it from the resolved
  // template would silently rewrite the URL the user arrived on.
  const worklist = useRunWorklist({
    kind: "qa",
    projectId,
    articleId,
    articleRoute: (id) => `/projects/${projectId}/articles/${id}/quality-assessment/${templateId}`,
  });

  const { userId } = useCurrentUser();
  const permissions = useComparisonPermissions(
    projectId ?? "",
    userId ?? "",
    "quality_assessment",
  );

  // What the form shows and how it is written (hydrate by stage, autosave,
  // the one accept path) — the same module the extraction screen uses.
  // Viewer writes 403 server-side; the form renders read-only and this gate
  // keeps the flush paths from firing them.
  const runValues = useRunValues({
    runDetail,
    currentUserId: userId,
    enabled: mayAnswer(runDetail, permissions.userRole),
  });
  const { values, updateValue, lastSavedAt, saveNow } = runValues;

  // AI suggestions over the session's instances. ``runId`` scopes the
  // suggestion query so a parallel extraction run on the same article doesn't
  // leak in. A rejected suggestion clears the field; autosave writes the clear.
  const {
    suggestions: loadedSuggestions,
    suggestionsReady: aiSuggestionsReady,
    rejectSuggestion: rejectAISuggestion,
    getSuggestionsHistory: getAISuggestionsHistory,
    refresh: refreshAISuggestions,
  } = useAISuggestions({
    articleId: articleId ?? "",
    runId: session?.runId,
    instanceIds: Object.values(session?.instancesByEntityType ?? {}),
    enabled: !!session,
    onSuggestionRejected: runValues.rejectProposal,
  });
  // While the reviewer can write, their confirmed decisions own which
  // suggestion is accepted (the server's caller-scoped status cannot express
  // a reversal) — the same reading extraction's review table makes.
  const editable = !!runDetail && isRunEditable(runDetail.run.stage) && mayAnswer(runDetail, permissions.userRole);
  const aiSuggestions = editable
    ? withReviewDecisionStatus(loadedSuggestions, runValues.isAccepted)
    : loadedSuggestions;
  // Accepting a suggestion (latest, or a version picked in the review
  // popover) is the reviewer's decision, recorded at once.
  const selectAISuggestion = async (instanceId: string, fieldId: string, id: string, value: unknown) => {
    const field = domains.flatMap((domain) => domain.fields).find((item) => item.id === fieldId);
    await runValues.acceptProposal({
      instanceId,
      fieldId,
      id,
      value,
      allowsNoInformation: field?.allows_no_information !== false,
    });
  };
  const acceptAISuggestion = async (instanceId: string, fieldId: string) => {
    const proposal = aiSuggestions[coordKey(instanceId, fieldId)];
    if (proposal) await selectAISuggestion(instanceId, fieldId, proposal.id, proposal.value);
  };

  // The overall-judgment banner is computed SERVER-side from the persisted
  // domain judgments, and autosave deliberately never invalidates
  // `runs.detail` (that would cost a run-view GET per debounce tick on every
  // screen). Without this sync the banner keeps its page-load value while the
  // reviewer edits, contradicting the domain judgments rendered right below
  // it. Scoped to the QA page, and gated on the template actually declaring
  // computed overalls so PROBAST / QUADAS-2 pay nothing.
  useRefetchOnSave({
    enabled: (runDetail?.derived_judgments?.length ?? 0) > 0,
    lastSavedAt,
    refetch: refetchRun,
  });

  const { extractForRun, loading: extractingAI } = useRunAIExtraction({
    onSuccess: async () => {
      await refetchRun();
      await refreshAISuggestions();
    },
  });

  // The reader stays closed on entry.
  const reader = useRunReader(false);
  // The form's section layout: the header's suggestion locate opens a section through it.
  const sectionNavRef = useRef<SectionNavHandle>(null);

  // Step-2 scope (PROBAST+AI v2): the `scope_rules` frozen in the run's
  // pinned template version name the sections the classified study type takes
  // out of play — the rules the finalize gate and the derivation read, so
  // screen and payload agree even after a re-import changed the live ones. It
  // badges those domains and takes them out of the rail's counts; it never
  // gates input.
  const outOfScope = outOfScopeSectionsOnForm(
    runDetail ? { scope_rules: runDetail.scope_rules ?? null } : null,
    domains,
    session?.instancesByEntityType,
    values,
  );

  // The rendered domains and the section rail over them, shared with extraction.
  const sectionNav = useQASectionNav(domains, session?.instancesByEntityType, values, outOfScope);

  // What nobody answered, for the question before publishing: the run's answers,
  // not the caller's, decide both the scope and what is missing.
  const answers = runAnswers(runDetail);
  const runScope = outOfScopeSectionsOnForm(
    runDetail ? { scope_rules: runDetail.scope_rules ?? null } : null,
    domains,
    session?.instancesByEntityType,
    answers,
  );
  const unansweredRequired = domains
    .filter((domain) => !runScope.has(domain.entityType.name))
    .flatMap((domain) => {
      const instanceId = session?.instancesByEntityType[domain.entityType.id];
      return instanceId ? domain.fields.filter((f) => f.is_required).map((f) => coordKey(instanceId, f.id)) : [];
    })
    .filter((key) => !(key in answers)).length;

  const lifecycle = useRunLifecycleScreen({
    kind: "qa",
    empty: sectionNav.questions.filter((question) => question.gap === "required"),
    unanswered: unansweredRequired,
    projectId,
    runId: session?.runId ?? null,
    runDetail,
    permissions,
    currentUserId: userId ?? "",
    values,
    unkept: runValues.unkept,
    keepPublished: runValues.keepPublished,
    saveNow,
    goToNextArticle: worklist.goToNextArticle,
    goToNextGap: () => sectionNavRef.current?.goToNextGap() ?? null,
    goToFirst: (questions) => sectionNavRef.current?.goToFirst(questions),
    // Owed override rationales, and what strands the run without them: see
    // lib/qa/rationaleGaps.
    requiredCoords: rationaleGapCoords(runDetail?.derived_judgments, session?.instancesByEntityType),
    refetchSession,
  });

  // Compare/consensus inputs derived from the QA template tree: one instance
  // per domain (session.instancesByEntityType), shaped for the shared
  // comparison table.
  const compareEntityTypes: ComparisonEntityType[] = domains.map(
    (domain) => ({
      id: domain.entityType.id,
      label: domain.entityType.label,
      // `ExtractionField` already satisfies `ComparisonField` structurally, so
      // pass it whole — a hand-written projection silently drops any attribute
      // it forgets (every key but `id` is optional), which is how the ADR-0016
      // disposition flag went missing on this path.
      fields: domain.fields,
    }),
  );
  const compareInstances: ComparisonInstance[] = domains
    .map((domain): ComparisonInstance | null => {
      const instanceId = session?.instancesByEntityType[domain.entityType.id];
      return instanceId
        ? {
            id: instanceId,
            entity_type_id: domain.entityType.id,
            parent_instance_id: null,
            label: null,
          }
        : null;
    })
    .filter((i): i is ComparisonInstance => i !== null);

  if (!projectId || !articleId || !templateId) {
    return (
      <div className="p-8 text-center text-muted-foreground">
        {t("qa", "missingRouteParams")}
      </div>
    );
  }

  const loading =
    resolvedTemplate.kind === "pending" || sessionLoading || templateLoading;
  const error =
    resolvedTemplate.kind === "missing"
      ? t("qa", "templateNotFound")
      : resolvedTemplate.kind === "error"
        ? t("qa", "templateLoadError")
        : (sessionError ?? templateError);

  const onExtractWithAI = () => {
    if (!session) return;
    void extractForRun({
      projectId,
      articleId,
      templateId: session.projectTemplateId,
      runId: session.runId,
      skipFieldsWithHumanProposals: true,
      autoAdvanceToReview: false,
    });
  };

  // Per-domain AI extract completion: refetch session + run + suggestions so
  // accepted proposals and their evidence surface (run may have re-resolved).
  const handleSectionExtractionComplete = async () => {
    await refetchSession();
    await refetchRun();
    await refreshAISuggestions();
  };

  const ready = !loading && !error && !!template && !!session;
  const showForm = ready && !lifecycle.inConsensusStage;

  const formPanel = (
    <div className="space-y-3 p-4" data-testid="qa-form-panel">
      {noForm ? (
        <div className="space-y-1 py-8 text-center text-sm" data-testid={noForm}>
          <p className="font-medium">{noFormText(noForm).title}</p>
          <p className="text-muted-foreground">{noFormText(noForm).desc}</p>
        </div>
      ) : error ? (
        <div
          className="rounded border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
          data-testid="qa-error"
        >
          {error}
        </div>
      ) : null}

      {loading ? (
        <RunFormSkeleton label={t("qa", "loadingTemplate")} />
      ) : null}

      {showForm && lifecycle.compare.active ? (
        <div data-testid="qa-compare-view">
          <RunReviewerComparison
            decisionsByCoord={lifecycle.reviewers.summary.decisionsByCoord}
            entityTypes={compareEntityTypes}
            instances={compareInstances}
            formValues={values}
            finalized={lifecycle.finalized}
            currentUserId={userId ?? null}
            reviewerLabelById={lifecycle.reviewers.profiles.labelById}
            reviewerAvatarById={lifecycle.reviewers.profiles.avatarById}
          />
        </div>
      ) : null}

      {showForm && template && session && !lifecycle.compare.active ? (
        <SectionNavLayout ref={sectionNavRef} items={sectionNav.items} activeId={sectionNav.activeId} questions={sectionNav.questions} onSelect={sectionNav.scrollToSection} onActivate={sectionNav.activateSection}
          toolbar={<QAFoundNothing questions={sectionNav.questions} values={values} suggestions={aiSuggestions} goToNext={(isGap) => sectionNavRef.current?.goToNextGap(isGap)} />}>
          <div className="space-y-3">
            {template.description ? (
              <p className="text-sm text-muted-foreground">
                {template.description}
              </p>
            ) : null}

            <OverallJudgmentBanner
              judgments={runDetail?.derived_judgments ?? []}
            />

            {domains.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t("qa", "noDomains")}
              </p>
            ) : (
              <div data-testid="qa-domains">
                {sectionNav.renderedDomains.map(({ domain, instanceId }, idx) => {
                  const valuesForDomain: Record<string, unknown> = {};
                  for (const f of domain.fields) {
                    const k = coordKey(instanceId, f.id);
                    if (k in values) valuesForDomain[f.id] = values[k];
                  }
                  return (
                    <div
                      key={domain.entityType.id}
                      ref={(el) => sectionNav.registerSection(domain.entityType.id, el)}
                      tabIndex={-1}
                      className="scroll-mt-4 outline-hidden"
                    >
                      <QASectionAccordion
                        domain={domain}
                        values={valuesForDomain}
                        onValueChange={(fieldId, value) =>
                          updateValue(instanceId, fieldId, value)
                        }
                        projectId={projectId}
                        articleId={articleId}
                        templateId={session.projectTemplateId}
                        runId={session.runId}
                        canRunAI={canRunAI}
                        onExtractionComplete={handleSectionExtractionComplete}
                        defaultOpen={idx === 0}
                        reviewerActivity={{
                          decisionsByCoord: lifecycle.reviewers.summary.decisionsByCoord,
                          labelById: lifecycle.reviewers.profiles.labelById,
                          avatarById: lifecycle.reviewers.profiles.avatarById,
                        }}
                        instanceId={instanceId}
                        aiSuggestions={aiSuggestions}
                        proposals={runDetail?.proposals}
                        onAcceptAI={acceptAISuggestion}
                        onRejectAI={rejectAISuggestion}
                        selectSuggestion={selectAISuggestion}
                        getSuggestionsHistory={getAISuggestionsHistory}
                        derivedJudgments={runDetail?.derived_judgments}
                        outOfScope={outOfScope.has(domain.entityType.name)}
                      />
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </SectionNavLayout>
      ) : null}
    </div>
  );

  return (
    <RunScreenShell
      lifecycle={lifecycle}
      runDetail={runDetail}
      permissions={permissions}
      currentUserId={userId ?? ""}
      worklist={worklist}
      reader={reader}
      projectId={projectId}
      articleId={articleId}
      title={worklist.currentArticle?.title ?? ""}
      titleAdornment={
        // Which tool this is: the title is the article's, as on the extraction screen.
        <Badge
          variant="outline"
          className="max-w-24 shrink-0 gap-1 border-warning/30 bg-warning/10 text-warning @[64rem]/headerbar:max-w-64"
          data-testid="qa-kind-badge"
          title={template ? `${t("layout", "navQualityAssessment")} · ${template.name} v${template.version}` : t("layout", "navQualityAssessment")}
        >
          <span className="sr-only">{t("layout", "navQualityAssessment")} </span>
          <span className="truncate">{template?.name || t("layout", "navQualityAssessment")}</span>
          {template && <span className="sr-only @[64rem]/headerbar:not-sr-only"> v{template.version}</span>}
        </Badge>
      }
      // Signaling questions are optional: no completeness metric.
      progress={{ completed: 0, total: 0, pct: 0 }}
      values={runValues}
      ai={{
        pendingCount: lifecycle.finalized ? 0 : countActionableSuggestions(aiSuggestions),
        canExtract: canRunAI && !!(session && runDetail && isRunEditable(runDetail.run.stage)),
        extracting: extractingAI,
        onExtract: onExtractWithAI,
        onOpenSuggestions: () => {
          // "Review N pending suggestions": open the domain holding the first
          // pending suggestion and scroll to it.
          const instanceId = firstPendingInstanceId(aiSuggestions);
          const pending = sectionNav.renderedDomains.find((r) => r.instanceId === instanceId);
          if (pending) sectionNavRef.current?.revealSection(pending.domain.entityType.id);
        },
      }}
      formPanel={formPanel}
      consensus={
        ready
          ? {
              entityTypes: compareEntityTypes,
              instances: compareInstances,
              formValues: values,
              aiTrace: {
                articleId,
                getHistory: (i, f) => getAISuggestionsHistory(i, f, 50),
                aiSuggestions: aiSuggestionsReady ? aiSuggestions : null,
              },
            }
          : null
      }
    />
  );
}
