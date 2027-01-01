/**
 * Quality Assessment landing — per-project view inside ProjectView.
 *
 * Four tabs named by ``?qaTab=``:
 *
 * 1. ``assessment``: ``HITLArticleTable`` with the status of every article
 *    against the active tool; ``HITLActiveTemplateBar`` (switch between the
 *    tools enabled in Configuration) sits in its toolbar, left of search.
 * 2. ``dashboard``: how many articles are published, in consensus and left.
 * 3. ``summary``: the finalized consensus judgments of the articles in scope
 *    (table, plus a traffic-light plot for PROBAST, PROBAST+AI, QUADAS-2).
 * 4. ``configuration``, for managers: enable or disable each global tool. A
 *    colleague who opens its address gets the first tab.
 *
 * Before a tool is chosen the other three show one state, `ChooseQualityTool`.
 *
 * Each row's action navigates to
 * ``/projects/:projectId/articles/:articleId/quality-assessment/:templateId``
 * with the active tool's id, so the person lands on the right session.
 */

import { useState, type ReactNode } from "react";
import { useSearchParams } from "react-router";
import { FileUp } from "lucide-react";

import { EngineGear } from "@/components/extraction/EngineGear";
import { ArticleProgressDashboard } from "@/components/hitl/ArticleProgressDashboard";
import {
  HITLActiveTemplateBar,
  useActiveTemplateSelection,
} from "@/components/hitl/HITLActiveTemplateBar";
import { HITLArticleTable } from "@/components/hitl/HITLArticleTable";
import { HITLExportDialog } from "@/components/hitl/HITLExportDialog";
import { ListSkeleton } from "@/components/hitl/ListSkeleton";
import { ManagerSetup } from "@/components/hitl/ManagerSetup";
import { ErrorState } from "@/components/patterns/ErrorState";
import { IconButton } from "@/components/patterns/IconButton";
import { ChooseQualityTool } from "@/components/quality/ChooseQualityTool";
import { QualityAssessmentConfiguration } from "@/components/quality/QualityAssessmentConfiguration";
import { QualitySummaryTab } from "@/components/quality/QualitySummaryTab";
import { ScopedView } from "@/components/scope/ScopedView";
import { useProjectTemplates } from "@/hooks/hitl/useProjectTemplates";
import { useProjectArticlesQuery } from "@/hooks/shared/useProjectArticlesQuery";
import { useScopeSelection } from "@/hooks/shared/useScopeSelection";
import { useProjectMemberRole } from "@/hooks/useProjectMemberRole";
import { t } from "@/lib/copy";

const QA_TABS = ["assessment", "dashboard", "summary", "configuration"] as const;

interface Props {
  projectId: string;
}

/** `fixed`: the page stands still and the list scrolls inside it; otherwise the page scrolls. */
function Page({ fixed = false, children }: { fixed?: boolean; children: ReactNode }) {
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="hitl-quality_assessment-interface">
      <div className={`flex min-h-0 flex-1 flex-col p-2 ${fixed ? "" : "overflow-y-auto"}`}>{children}</div>
    </div>
  );
}

export function QualityAssessmentInterface({ projectId }: Props) {
  const [searchParams] = useSearchParams();
  const member = useProjectMemberRole(projectId);
  const { isManager, role } = member;

  const namedTab = QA_TABS.find((tab) => tab === searchParams.get("qaTab")) ?? "assessment";
  const closedToRole = namedTab === "configuration" && role !== null && !isManager;
  const activeTab = closedToRole ? "assessment" : namedTab;

  const templatesQuery = useProjectTemplates({ projectId, kind: "quality_assessment" });
  const templates = templatesQuery.data ?? [];
  const { activeTemplate, selectTemplate } = useActiveTemplateSelection(templates);

  // One scope for the table, the dashboard and the export candidates: the
  // scope read decides which articles are listed (``?scope=``).
  const selection = useScopeSelection(projectId);
  const listScope = selection.status === "ready" ? selection.scope : null;
  const scoped = useProjectArticlesQuery(projectId, listScope);
  const exportIds = (scoped.data ?? []).map((a) => a.id);
  const [showExportDialog, setShowExportDialog] = useState(false);

  if (activeTab === "configuration") {
    return (
      <Page>
        <ManagerSetup member={member} others={null}>
          <QualityAssessmentConfiguration projectId={projectId} />
        </ManagerSetup>
      </Page>
    );
  }

  // Unread is not "no tool": offering a second one over a live one would split the work.
  if (templatesQuery.data === undefined) {
    return (
      <Page>
        {templatesQuery.isError ? (
          <ErrorState
            title={t("qa", "toolsErrorTitle")}
            message={t("hitl", "tryAgainBody")}
            onRetry={() => void templatesQuery.refetch()}
          />
        ) : (
          <ListSkeleton testId="qa-tools-loading" />
        )}
      </Page>
    );
  }

  if (!activeTemplate) {
    return (
      <Page>
        <ChooseQualityTool projectId={projectId} member={member} />
      </Page>
    );
  }

  const toolBar = (
    <HITLActiveTemplateBar templates={templates} activeTemplate={activeTemplate} onSelect={selectTemplate} />
  );

  if (activeTab === "summary") {
    return (
      <Page>
        <QualitySummaryTab
          projectId={projectId}
          selection={selection}
          templates={templates}
          activeTemplate={activeTemplate}
          onSelectTemplate={selectTemplate}
          member={member}
        />
      </Page>
    );
  }

  if (activeTab === "dashboard") {
    return (
      <Page>
        <div className="@container/listbar shrink-0 pb-2">{toolBar}</div>
        <ScopedView projectId={projectId} selection={selection} templateId={activeTemplate.id}>
          {(scope) => (
            <ArticleProgressDashboard
              kind="quality_assessment"
              projectId={projectId}
              templateId={activeTemplate.id}
              templateSchema={activeTemplate.schema}
              scope={scope}
            />
          )}
        </ScopedView>
      </Page>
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
    <Page fixed>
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
            canAnswer={role !== "viewer"}
            rowActionHref={(articleId) =>
              `/projects/${projectId}/articles/${articleId}/quality-assessment/${activeTemplate.id}`
            }
            toolbarLeading={toolBar}
            toolbarActions={toolbarActions}
          />
        )}
      </ScopedView>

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
          canAnswer={role !== "viewer"}
          kind="quality_assessment"
        />
      )}
    </Page>
  );
}
