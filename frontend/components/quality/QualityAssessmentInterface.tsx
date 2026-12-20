/**
 * Quality Assessment landing — per-project view inside ProjectView.
 *
 * Four tabs synced to ``?qaTab=``:
 *
 * 1. ``assessment``: ``HITLArticleTable`` showing every article with progress
 *    and status against the active tool; ``HITLActiveTemplateBar`` (switch
 *    between the tools enabled in Configuration) sits in its toolbar, left
 *    of search.
 * 2. ``dashboard``: project-level counters for the active tool.
 * 3. ``summary``: the finalized consensus judgments of the reports in scope
 *    (table, plus a traffic-light plot for PROBAST, PROBAST+AI, QUADAS-2).
 * 4. ``configuration``: ``QualityAssessmentConfiguration`` lets the user
 *    enable / disable each global QA template independently for the project.
 *
 * Each row's "Open" action navigates to
 * ``/projects/:projectId/articles/:articleId/quality-assessment/:templateId``
 * with the bar-selected template id, so the user lands on the right session.
 */

import { useState } from "react";
import { useSearchParams } from "react-router";
import { CheckCircle, FileText, FileUp, ShieldCheck } from "lucide-react";

import { ErrorState } from "@/components/patterns/ErrorState";
import { IconButton } from "@/components/patterns/IconButton";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { t } from "@/lib/copy";
import {
  HITLActiveTemplateBar,
  useActiveTemplateSelection,
} from "@/components/hitl/HITLActiveTemplateBar";
import { HITLArticleTable } from "@/components/hitl/HITLArticleTable";
import {EngineGear} from '@/components/extraction/EngineGear';
import { HITLExportDialog } from "@/components/hitl/HITLExportDialog";
import { QualityAssessmentConfiguration } from "@/components/quality/QualityAssessmentConfiguration";
import { QualitySummaryTab } from "@/components/quality/QualitySummaryTab";
import { useCallerArticleProgress } from "@/hooks/extraction/useCallerArticleProgress";
import { useProjectTemplates } from "@/hooks/hitl/useProjectTemplates";
import { useProjectMemberRole } from "@/hooks/useProjectMemberRole";
import { useProjectArticlesQuery } from "@/hooks/shared/useProjectArticlesQuery";
import { useScopeSelection } from "@/hooks/shared/useScopeSelection";
import { ScopedView } from "@/components/scope/ScopedView";

type QaTab = "assessment" | "dashboard" | "summary" | "configuration";

interface Props {
  projectId: string;
}

export function QualityAssessmentInterface({ projectId }: Props) {
  const [searchParams] = useSearchParams();

  const tabFromUrl = searchParams.get("qaTab") as QaTab | null;
  const activeTab: QaTab =
    tabFromUrl && ["assessment", "dashboard", "summary", "configuration"].includes(tabFromUrl)
      ? tabFromUrl
      : "assessment";

  const {data, isLoading: templatesLoading} = useProjectTemplates({
    projectId,
    kind: "quality_assessment",
  });
  const templates = data ?? [];

  const { activeTemplate, selectTemplate } = useActiveTemplateSelection(templates);

  // One scope for the table, the dashboard and the export candidates: the
  // scope read decides which reports are listed (``?scope=``).
  const selection = useScopeSelection(projectId);
  const listScope = selection.status === "ready" ? selection.scope : null;
  const scoped = useProjectArticlesQuery(projectId, listScope);
  const exportIds = (scoped.data ?? []).map((a) => a.id);
  const { isManager } = useProjectMemberRole(projectId);
  const [showExportDialog, setShowExportDialog] = useState(false);

  // Dashboard counters — same shape as extraction's stats card row. They derive
  // from the reads the worklist already shares instead of an ad-hoc fetch, and
  // a failed read renders an error state: zeros would read as "nothing started".
  // Both reads stay disabled off the dashboard tab.
  const onDashboard = activeTab === "dashboard";
  const dashboardArticles = useProjectArticlesQuery(projectId, listScope, { enabled: onDashboard });
  const dashboardTemplateId = onDashboard ? activeTemplate?.id : undefined;
  const progress = useCallerArticleProgress(
    projectId,
    dashboardTemplateId,
    "quality_assessment",
  );

  const totalArticles = dashboardArticles.data?.length ?? 0;
  // The progress map spans every article of the project with an instance of
  // the tool: count only the in-scope ones, or "3 of 2 started" is possible.
  const assessmentsStarted = (dashboardArticles.data ?? []).filter((a) =>
    progress.valuesByArticle.has(a.id),
  ).length;
  const progressPercentage =
    totalArticles > 0 ? Math.round((assessmentsStarted / totalArticles) * 100) : 0;

  const retryDashboard = () => {
    void dashboardArticles.refetch();
    // refetch() ignores `enabled: false`: a disabled progress read (no user or
    // no active template) must stay unrequested.
    if (!progress.isUnavailable) void progress.refetch();
  };

  if (activeTab === "configuration") {
    return (
      <div className="flex h-full min-h-0 flex-col" data-testid="hitl-quality_assessment-interface">
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <QualityAssessmentConfiguration projectId={projectId} />
        </div>
      </div>
    );
  }

  if (activeTab === "summary") {
    return (
      <div className="flex h-full min-h-0 flex-col" data-testid="hitl-quality_assessment-interface">
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-2">
          <QualitySummaryTab
            projectId={projectId}
            selection={selection}
            templates={templates}
            activeTemplate={activeTemplate}
            onSelectTemplate={selectTemplate}
            isManager={isManager}
          />
        </div>
      </div>
    );
  }

  if (activeTab === "dashboard") {
    return (
      <div className="flex h-full min-h-0 flex-col" data-testid="hitl-quality_assessment-interface">
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          <ScopedView projectId={projectId} selection={selection} templateId={activeTemplate?.id}>
            {() => (
          progress.isAuthResolving ? (
            <Skeleton data-testid="qa-dashboard-skeleton" className="h-28 w-full" />
          ) : progress.isSignedOut ? (
            <ErrorState message={t("extraction", "progressUnavailable")} />
          ) : dashboardArticles.isError || progress.isError ? (
            <ErrorState message={t("qa", "dashboardLoadError")} onRetry={retryDashboard} />
          ) : dashboardArticles.isPending || progress.isLoading ? (
            // Pending, including a paused read: zeros would read as "nothing started".
            <Skeleton data-testid="qa-dashboard-skeleton" className="h-28 w-full" />
          ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            <Card className="border-border/40 shadow-elev-popover">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 px-4 pb-1 pt-4">
                <CardTitle className="text-[13px] font-medium">
                  {t("extraction", "dashboardArticles")}
                </CardTitle>
                <FileText className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
              </CardHeader>
              <CardContent className="px-4 pb-4">
                <div className="text-xl font-bold">{totalArticles}</div>
                <p className="text-[13px] text-muted-foreground">
                  {t("extraction", "dashboardInProject")}
                </p>
              </CardContent>
            </Card>
            <Card className="border-border/40 shadow-elev-popover">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 px-4 pb-1 pt-4">
                <CardTitle className="text-[13px] font-medium">
                  {t("extraction", "dashboardExtractionsStarted")}
                </CardTitle>
                <CheckCircle className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
              </CardHeader>
              <CardContent className="px-4 pb-4">
                <div className="text-xl font-bold">{assessmentsStarted}</div>
                <p className="text-[13px] text-muted-foreground">
                  {activeTemplate?.name ?? "—"}
                </p>
              </CardContent>
            </Card>
            <Card className="border-border/40 shadow-elev-popover">
              <CardHeader className="flex flex-row items-center justify-between space-y-0 px-4 pb-1 pt-4">
                <CardTitle className="text-[13px] font-medium">
                  {t("extraction", "dashboardProgress")}
                </CardTitle>
                <ShieldCheck className="h-4 w-4 text-muted-foreground" strokeWidth={1.5} />
              </CardHeader>
              <CardContent className="px-4 pb-4">
                <div className="text-xl font-bold">{progressPercentage}%</div>
                <p className="text-[13px] text-muted-foreground">
                  {t("qa", "dashboardDesc")}
                </p>
              </CardContent>
            </Card>
          </div>
          )
            )}
          </ScopedView>
        </div>
      </div>
    );
  }

  // assessment tab
  if (templatesLoading) {
    return (
      <div className="flex h-full min-h-0 flex-col" data-testid="hitl-quality_assessment-interface">
        <div className="flex min-h-0 flex-1 flex-col p-2">
          <div className="space-y-3">
            <Skeleton className="h-10 w-full max-w-md" />
            <Skeleton className="h-72 w-full" />
          </div>
        </div>
      </div>
    );
  }

  if (!activeTemplate) {
    return (
      <div className="flex h-full min-h-0 flex-col" data-testid="hitl-quality_assessment-interface">
        <div className="flex min-h-0 flex-1 flex-col p-2">
          <div className="space-y-3">
            <HITLActiveTemplateBar
              templates={templates}
              activeTemplate={null}
              onSelect={selectTemplate}
            />
            <Card className="border-border/40">
              <CardHeader>
                <CardTitle className="text-base">
                  {t("qa", "noTemplatesTitle")}
                </CardTitle>
                <CardDescription>{t("qa", "activeTemplateNone")}</CardDescription>
              </CardHeader>
            </Card>
          </div>
        </div>
      </div>
    );
  }

  const toolbarActions = (
    <>
      <IconButton
        label={t("extraction", "exportButton")}
        onClick={() => setShowExportDialog(true)}
        disabled={listScope === null || exportIds.length === 0}
        data-testid="qa-export-button"
        icon={<FileUp strokeWidth={1.5} />}
      />
      <EngineGear projectId={projectId} />
    </>
  );

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="hitl-quality_assessment-interface">
      <div className="flex min-h-0 flex-1 flex-col p-2">
        <ScopedView
          projectId={projectId}
          selection={selection}
          templateId={activeTemplate.id}
          emptyActions={toolbarActions}
        >
          {(scope) => (
            <HITLArticleTable
              scope={scope}
              kind="quality_assessment"
              projectId={projectId}
              templateId={activeTemplate.id}
              templateSchema={activeTemplate.schema}
              rowActionHref={(articleId, templateId) =>
                `/projects/${projectId}/articles/${articleId}/quality-assessment/${templateId}`
              }
              emptyTitle={t("qa", "noArticlesForListTitle")}
              emptyDescription={t("qa", "noArticlesForListDesc")}
              toolbarLeading={
                <HITLActiveTemplateBar
                  templates={templates}
                  activeTemplate={activeTemplate}
                  onSelect={selectTemplate}
                />
              }
              toolbarActions={toolbarActions}
            />
          )}
        </ScopedView>
      </div>

      {/* The active tool leads the list: it is the dialog's default tick.
          Mounted only once the scope is known: never a silent `all`. */}
      {listScope && (
      <HITLExportDialog
        open={showExportDialog}
        onOpenChange={setShowExportDialog}
        projectId={projectId}
        templates={[
          { id: activeTemplate.id, name: activeTemplate.name },
          ...templates
            .filter((tpl) => tpl.id !== activeTemplate.id)
            .map((tpl) => ({ id: tpl.id, name: tpl.name })),
        ]}
        currentListIds={exportIds}
        scope={listScope}
        isManager={isManager}
      />
      )}
    </div>
  );
}
