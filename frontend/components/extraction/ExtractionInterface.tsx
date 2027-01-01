/**
 * Extraction landing — per-project view inside ProjectView.
 *
 * Four tabs named by `?extractionTab=`: the worklist (`HITLArticleTable`), the
 * dashboard, the analysis and, for managers, the configuration of the form. A
 * colleague who opens the address of the configuration gets the worklist.
 *
 * Before the project has a form all four show one state: a manager makes or
 * picks one there, everybody else learns who does.
 */

import {useEffect, useRef, useState} from 'react';
import {useLocation, useSearchParams} from 'react-router';
import {ClipboardList, FileUp} from 'lucide-react';

import {AnalysisView} from '@/components/analysis/AnalysisView';
import {ArticleProgressDashboard} from '@/components/hitl/ArticleProgressDashboard';
import {HITLArticleTable} from '@/components/hitl/HITLArticleTable';
import {HITLExportDialog} from '@/components/hitl/HITLExportDialog';
import {ListSkeleton} from '@/components/hitl/ListSkeleton';
import {ManagerSetup} from '@/components/hitl/ManagerSetup';
import {ErrorState} from '@/components/patterns/ErrorState';
import {IconButton} from '@/components/patterns/IconButton';
import {ScopedView} from '@/components/scope/ScopedView';
import {EmptyListState} from '@/components/shared/list';
import {useTemplateConfigCaches} from '@/hooks/extraction/useTemplateRepublish';
import {useInvalidateProjectTemplates, useProjectTemplates} from '@/hooks/hitl/useProjectTemplates';
import {useProjectArticlesQuery} from '@/hooks/shared/useProjectArticlesQuery';
import {useScopeSelection} from '@/hooks/shared/useScopeSelection';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {asksForNumbers} from '@/lib/analysis/showNumbers';
import {t} from '@/lib/copy';
import {ConfigureTemplateCards} from './config/ConfigureTemplateCards';
import {CreateCustomTemplateDialog, ImportTemplateDialog} from './dialogs';
import {EngineGear} from './EngineGear';
import {TemplateConfigEditor} from './TemplateConfigEditor';

/** The Extraction sub-views; `sectionViews.ts` registers the same values for the switcher. */
const EXTRACTION_TABS = ['extraction', 'dashboard', 'analysis', 'configuration'] as const;

interface ExtractionInterfaceProps {
  projectId: string;
}

export function ExtractionInterface({projectId}: ExtractionInterfaceProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const member = useProjectMemberRole(projectId);
  const {isManager, role} = member;

  // The address alone says which view is open. Opening writes nothing: a write
  // that lands after a Back would bring the person here again.
  const namedTab = EXTRACTION_TABS.find((tab) => tab === searchParams.get('extractionTab')) ?? 'extraction';
  const closedToRole = namedTab === 'configuration' && role !== null && !isManager;
  const activeTab = closedToRole ? 'extraction' : namedTab;

  const [chosenTemplateId, setChosenTemplateId] = useState<string | null>(null);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);

  const selection = useScopeSelection(projectId);
  const listScope = selection.status === 'ready' ? selection.scope : null;
  const exportIds = (useProjectArticlesQuery(projectId, listScope).data ?? []).map((a) => a.id);

  // One cached query, shared with the "switch template" list inside the import
  // dialog; every write invalidates it. Not `useHITLProjectTemplates`: that
  // one waits for the catalogue too, which nothing here renders.
  const templatesQuery = useProjectTemplates({projectId, kind: 'extraction'});
  const templates = templatesQuery.data ?? [];
  // `chosenTemplateId` holds UI intent only — what the user last picked or
  // imported. The selection itself is DERIVED from the list, so a template
  // that was deleted or replaced can never linger as a stale selection.
  // `templates` is the active set, newest first, so the fallback covers both
  // the first paint and an id the list no longer has.
  const activeTemplate = templates.find((tpl) => tpl.id === chosenTemplateId) ?? templates[0] ?? null;

  const invalidateProjectTemplates = useInvalidateProjectTemplates();
  const {invalidateAfterImport} = useTemplateConfigCaches(projectId, undefined);
  /**
   * The active template changed to `templateId` — after a catalogue import,
   * a file import, a creation or a Switch, from EITHER dialog instance (the
   * ones below or the one inside TemplateConfigEditor). It points at the new
   * row and leaves the address alone: the person may have gone elsewhere
   * meanwhile. Server-side work published too, possibly for a different
   * template — hence the id-free `.all` invalidation of the structure caches,
   * beside the list query that `invalidateAfterImport` does not cover.
   */
  const handleActiveTemplateChanged = (templateId: string) => {
    void invalidateProjectTemplates();
    void invalidateAfterImport();
    setChosenTemplateId(templateId);
  };

  // Whether the person still waits in the create dialog when its answer arrives.
  const waitsForForm = useRef(false);
  useEffect(() => {
    waitsForForm.current = showCreateDialog;
    return () => {
      waitsForForm.current = false;
    };
  }, [showCreateDialog]);

  /** A new form has no question yet, so its first one comes next: the configuration opens on writing it. */
  const handleFormCreated = (templateId: string) => {
    handleActiveTemplateChanged(templateId);
    if (!waitsForForm.current || activeTab === 'configuration') return;
    setSearchParams((params) => {
      params.set('extractionTab', 'configuration');
      return params;
    });
  };

  const toolbarActions = (
    <>
      <IconButton
        label={t('extraction', 'exportButton')}
        onClick={() => setShowExportDialog(true)}
        disabled={listScope === null || exportIds.length === 0}
        data-testid="extraction-export-button"
        icon={<FileUp strokeWidth={1.5} />}
      />
      <EngineGear projectId={projectId} />
    </>
  );

  const renderTab = () => {
    // Unread is not "no form": offering a second one over a live one would replace it.
    if (templatesQuery.data === undefined) {
      return templatesQuery.isError ? (
        <ErrorState
          title={t('extraction', 'errorLoadTemplates')}
          message={t('hitl', 'tryAgainBody')}
          onRetry={() => void templatesQuery.refetch()}
        />
      ) : (
        <ListSkeleton testId="extraction-form-loading" />
      );
    }
    if (!activeTemplate) {
      return (
        <ManagerSetup
          member={member}
          others={
            <EmptyListState
              icon={ClipboardList}
              title={t('extraction', 'noFormTitle')}
              description={t('extraction', 'noFormOthers')}
            />
          }
        >
          <ConfigureTemplateCards
            projectId={projectId}
            onCreateTemplate={() => setShowCreateDialog(true)}
            onImportTemplate={() => setShowImportDialog(true)}
          />
        </ManagerSetup>
      );
    }
    switch (activeTab) {
      case 'extraction':
        return (
          <ScopedView
            projectId={projectId}
            selection={selection}
            templateId={activeTemplate.id}
            emptyActions={toolbarActions}
          >
            {(scope) => (
              <HITLArticleTable
                kind="extraction"
                projectId={projectId}
                templateId={activeTemplate.id}
                scope={scope}
                canAnswer={role !== 'viewer'}
                rowActionHref={(articleId) => `/projects/${projectId}/extraction/${articleId}`}
                toolbarActions={toolbarActions}
              />
            )}
          </ScopedView>
        );
      case 'dashboard':
        return (
          <ScopedView projectId={projectId} selection={selection} templateId={activeTemplate.id}>
            {(scope) => (
              <ArticleProgressDashboard
                kind="extraction"
                projectId={projectId}
                templateId={activeTemplate.id}
                scope={scope}
              />
            )}
          </ScopedView>
        );
      case 'analysis':
        return (
          <ScopedView projectId={projectId} selection={selection} templateId={activeTemplate.id}>
            {(scope) => (
              <AnalysisView
                projectId={projectId}
                templateId={activeTemplate.id}
                scope={scope}
                isManager={isManager}
              />
            )}
          </ScopedView>
        );
      case 'configuration':
        return (
          <ManagerSetup member={member} others={null}>
            <TemplateConfigEditor
              // The key remounts the editor per template: the instruction draft,
              // selection and undo history must never carry across a switch.
              key={activeTemplate.id}
              projectId={projectId}
              templateId={activeTemplate.id}
              templateName={activeTemplate.name}
              onActiveTemplateChanged={handleActiveTemplateChanged}
              showNumbers={asksForNumbers(location.state)}
            />
          </ManagerSetup>
        );
    }
  };

  // The worklist scrolls inside itself. The configuration's grid does too; its
  // page scrolls only when the fixed rows around the grid outgrow a short
  // window, so that no control is clipped out of reach.
  const scrolls = activeTab !== 'extraction' || !activeTemplate;
  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="hitl-extraction-interface">
      <div className={`flex min-h-0 flex-1 flex-col p-2 ${scrolls ? 'overflow-y-auto' : ''}`}>{renderTab()}</div>

      <ImportTemplateDialog
        projectId={projectId}
        open={showImportDialog}
        onOpenChange={setShowImportDialog}
        onActiveTemplateChanged={handleActiveTemplateChanged}
      />
      <CreateCustomTemplateDialog
        projectId={projectId}
        open={showCreateDialog}
        onOpenChange={setShowCreateDialog}
        onTemplateCreated={handleFormCreated}
      />
      {activeTemplate && listScope && (
        <HITLExportDialog
          open={showExportDialog}
          onOpenChange={setShowExportDialog}
          projectId={projectId}
          templates={[{id: activeTemplate.id, name: activeTemplate.name}]}
          currentListIds={exportIds}
          scope={listScope}
          isManager={isManager}
          canAnswer={role !== 'viewer'}
          kind="extraction"
        />
      )}
    </div>
  );
}
