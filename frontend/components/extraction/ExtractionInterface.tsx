/**
 * Main interface for data extraction
 *
 * Manages the full data extraction flow for a project,
 * including templates, instances and values.
 */

import {useEffect, useState} from 'react';
import {useSearchParams} from 'react-router';
import {Card, CardContent, CardHeader, CardTitle} from '@/components/ui/card';
import {Button} from '@/components/ui/button';
import {IconButton} from '@/components/patterns/IconButton';
import {ErrorState} from '@/components/patterns/ErrorState';
import {Skeleton} from '@/components/ui/skeleton';
import {AlertCircle, FileUp, Settings} from 'lucide-react';
import {useInvalidateProjectTemplates, useProjectTemplates} from '@/hooks/hitl/useProjectTemplates';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {resolveProgressGate, useCallerArticleProgress} from '@/hooks/extraction/useCallerArticleProgress';
import {useActiveTemplateStructure} from '@/hooks/extraction/useActiveTemplateStructure';
import {computeRowProgress} from '@/lib/extraction/progress';
import {ArticleExtractionTable} from './ArticleExtractionTable';
import {EngineGear} from './EngineGear';
import {ConfigureTemplateCards} from './config/ConfigureTemplateCards';
import {ConfigureTemplateFirst} from './config/ConfigureTemplateFirst';
import {HITLExportDialog} from '@/components/hitl/HITLExportDialog';
import {TemplateConfigEditor} from './TemplateConfigEditor';
import {CreateCustomTemplateDialog, ImportTemplateDialog} from './dialogs';
import {useProjectArticlesQuery} from '@/hooks/shared/useProjectArticlesQuery';
import {useScopeSelection} from '@/hooks/shared/useScopeSelection';
import {ScopedView} from '@/components/scope/ScopedView';
import {AnalysisView} from '@/components/analysis/AnalysisView';
import {useTemplateConfigCaches} from '@/hooks/extraction/useTemplateRepublish';
import {t} from '@/lib/copy';

/** The Extraction sub-views; `sectionViews.ts` registers the same values for the switcher. */
const EXTRACTION_TABS = ['extraction', 'dashboard', 'analysis', 'configuration'] as const;
type ExtractionTab = (typeof EXTRACTION_TABS)[number];

function parseExtractionTab(raw: string | null): ExtractionTab | null {
  return EXTRACTION_TABS.find((tab) => tab === raw) ?? null;
}

interface ExtractionInterfaceProps {
  projectId: string;
}

export function ExtractionInterface({ projectId }: ExtractionInterfaceProps) {
  const {invalidateAfterImport} = useTemplateConfigCaches(projectId, undefined);
  const [searchParams, setSearchParams] = useSearchParams();

    // Read tab from URL or use default
  const initialTab = parseExtractionTab(searchParams.get('extractionTab')) ?? 'extraction';

  const [activeTemplateId, setActiveTemplateId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<ExtractionTab>(initialTab);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [showCreateCustomDialog, setShowCreateCustomDialog] = useState(false);
  const [showExportDialog, setShowExportDialog] = useState(false);
  // One query definition with the QA dashboard: one shared cache entry (R18).
  const selection = useScopeSelection(projectId);
  const listScope = selection.status === 'ready' ? selection.scope : null;
  const articlesQuery = useProjectArticlesQuery(projectId, listScope);
  const articles = articlesQuery.data ?? [];

    // The project's templates: one cached query, shared with the "switch
    // template" list inside the import dialog. Every write invalidates it.
    // Deliberately NOT useHITLProjectTemplates — the catalogue moved into the
    // import dialog, and that hook ORs the two loading flags, so taking it
    // here would block this panel's first paint on a fetch nothing renders.
  const projectTemplatesQuery = useProjectTemplates({projectId, kind: 'extraction'});
  const templates = projectTemplatesQuery.data ?? [];
  const templatesLoading = projectTemplatesQuery.isLoading;
  const templatesError = projectTemplatesQuery.error?.message ?? null;
  const invalidateProjectTemplates = useInvalidateProjectTemplates();

    // `activeTemplateId` holds UI intent only — what the user last picked or
    // imported. The selection itself is DERIVED from the list, so a template
    // that was deleted or replaced can never linger as a stale selection.
    // `templates` is the active set, newest first, so the fallback covers both
    // the first paint and an id the list no longer has.
  const activeTemplate =
    templates.find((tpl) => tpl.id === activeTemplateId) ?? templates[0] ?? null;

  // Per-article values + required-field structure, shared with the list tables
  // through the one caller-progress gate (R37).
  const progress = useCallerArticleProgress(projectId, activeTemplate?.id, 'extraction');
  // ACTIVE snapshot (B-3a). Loading/error must render a placeholder, never
  // stats computed from an empty tree (reads as inflated completeness).
  const structure = useActiveTemplateStructure(projectId, activeTemplate?.id);
  const {entityTypes} = structure;

  const extractionStats = (() => {
    const totalArticles = articles.length;
    let completed = 0;
    let sum = 0;
    // Completeness distribution buckets for the dashboard bar.
    let empty = 0;
    let partial = 0;
    for (const article of articles) {
      const d = progress.valuesByArticle.get(article.id);
      const pct = d ? computeRowProgress(d.instances, d.values, entityTypes) : 0;
      sum += pct;
      if (pct >= 100) completed += 1;
      else if (pct <= 0) empty += 1;
      else partial += 1;
    }
    return {
      totalArticles,
      extractionsStarted: articles.filter((a) => progress.valuesByArticle.has(a.id)).length,
      extractionsCompleted: completed,
      progressPercentage: totalArticles > 0 ? Math.round(sum / totalArticles) : 0,
      distribution: { empty, partial, complete: completed },
    };
  })();

  // Completeness distribution segments for the dashboard bar (0% / 1–99% /
  // 100%), derived from the per-article pct already summed above.
  const dashboardBuckets = (() => {
    const { empty, partial, complete } = extractionStats.distribution;
    const total = extractionStats.totalArticles;
    const pct = (n: number) => (total > 0 ? (n / total) * 100 : 0);
    return [
      {
        key: 'notStarted',
        count: empty,
        widthPct: pct(empty),
        bar: 'bg-muted-foreground/25',
        dot: 'bg-muted-foreground/40',
        label: t('extraction', 'dashboardBucketNotStarted'),
      },
      {
        key: 'inProgress',
        count: partial,
        widthPct: pct(partial),
        bar: 'bg-info',
        dot: 'bg-info',
        label: t('extraction', 'dashboardBucketInProgress'),
      },
      {
        key: 'complete',
        count: complete,
        widthPct: pct(complete),
        bar: 'bg-success',
        dot: 'bg-success',
        label: t('extraction', 'dashboardBucketComplete'),
      },
    ];
  })();

    // Pre-select template when opening import dialog from config list

    const {isManager, loading: roleLoading} = useProjectMemberRole(projectId);

    // Non-manager cannot access Configuration: clamp back to extraction.
    // Render-phase invariant — the guard guarantees termination.
    if (!roleLoading && !isManager && activeTab === 'configuration') {
        setActiveTab('extraction');
    }

    // Sync activeTab FROM URL when bar (ProjectView) changes extractionTab param
    // (adjusted during render instead of via effect).
    const [prevSearchParams, setPrevSearchParams] = useState(searchParams);
    if (searchParams !== prevSearchParams) {
        setPrevSearchParams(searchParams);
        const urlTab = parseExtractionTab(searchParams.get('extractionTab'));
        if (urlTab && urlTab !== activeTab) {
            setActiveTab(urlTab);
        }
    }

    // Sync active tab with URL
  useEffect(() => {
    const newParams = new URLSearchParams(searchParams);
    newParams.set('extractionTab', activeTab);
    setSearchParams(newParams, { replace: true });
  }, [activeTab, searchParams, setSearchParams]);

    // Change tab and update URL
  const handleTabChange = (tab: ExtractionTab) => {
    setActiveTab(tab);
  };

  const renderConfigureCard = () => (
          <Card className="border-info/30 bg-info/5">
              <CardContent className="pt-4 pb-4 px-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start space-x-3">
                  <Settings className="h-4 w-4 text-info mt-0.5 shrink-0" strokeWidth={1.5}/>
                <div>
                    <p className="text-[13px] font-medium text-foreground">{t('extraction', 'dashboardConfigureTitle')}</p>
                    <p className="text-[13px] text-muted-foreground mt-1">
                        {t('extraction', 'dashboardConfigureDesc')}
                  </p>
                  <div className="mt-3 space-y-2">
                      <p className="text-[13px] text-foreground font-medium">{t('extraction', 'dashboardYouCan')}</p>
                      <ul className="text-[13px] text-muted-foreground space-y-1 ml-4">
                          <li>• {t('extraction', 'dashboardImportCharmsOption')}</li>
                          <li>• {t('extraction', 'dashboardCreateSectionsOption')}</li>
                    </ul>
                  </div>
                </div>
              </div>
                      <Button onClick={() => setActiveTab('configuration')} className="w-full sm:w-auto sm:ml-4">
                    <Settings className="h-4 w-4 mr-2" strokeWidth={1.5}/>
                    {t('extraction', 'dashboardConfigureButton')}
              </Button>
            </div>
          </CardContent>
        </Card>
  );

    // Render Dashboard tab
  const renderDashboard = () => {
    const skeleton = <Skeleton data-testid="dashboard-skeleton" className="h-48 w-full rounded-md border" />;
    const loadError = (onRetry: () => void) => (
      <ErrorState message={t('extraction', 'errorLoadProgress')} onRetry={onRetry} />
    );
    // R18, first match wins (templates LOADING never reaches here). 1. First template load failed, nothing
    // cached: the page-level ErrorState is the one surface. A failed REFETCH keeps `data` and falls through.
    if (projectTemplatesQuery.isError && projectTemplatesQuery.data === undefined) return null;
    // 2. Before 3-8: without a template both progress reads are disabled and structure stays pending.
    if (!activeTemplate) return renderConfigureCard();
    if (articlesQuery.isPending) return skeleton; // 3
    // 4. The article query keys on projectId alone, so its retry refetches that query, not progress.
    if (articlesQuery.isError) return loadError(() => void articlesQuery.refetch());
    // 5-8, in the ONE shared order (R37): auth resolving, signed out, a failed read (retry only it), pending reads.
    const gate = resolveProgressGate(progress, structure);
    if (gate.state === 'authResolving' || gate.state === 'loading') return skeleton; // 5, 8
    if (gate.state === 'signedOut') return <ErrorState message={t('extraction', 'progressUnavailable')} />; // 6
    if (gate.state === 'error') return loadError(gate.retry); // 7
    // 9. The figures.
    return (
      <div className="space-y-4">
          {/* Dense stat strip — one bordered row of figures (replaces the
              three oversized single-number cards). */}
          <Card className="border-border/40 shadow-elev-popover">
              <CardContent className="p-0">
                  {/* Hairlines come from the container background showing through
                      1px gaps, NOT from divide-*: on a grid that wraps to 2x2
                      below sm, divide-* paints a spurious rule on the outer
                      edge (right/bottom under v4, left/top under v3). */}
                  <div className="grid grid-cols-2 gap-px bg-border/40 sm:grid-cols-4">
                      <div className="bg-card px-4 py-3">
                          <div className="text-xl font-semibold tabular-nums">{extractionStats.totalArticles}</div>
                          <p className="mt-0.5 text-[12px] text-muted-foreground">{t('extraction', 'dashboardArticles')}</p>
                      </div>
                      <div className="bg-card px-4 py-3">
                          <div className="text-xl font-semibold tabular-nums">{extractionStats.extractionsStarted}</div>
                          <p className="mt-0.5 text-[12px] text-muted-foreground">{t('extraction', 'dashboardStatInExtraction')}</p>
                      </div>
                      <div className="bg-card px-4 py-3">
                          <div className="text-xl font-semibold tabular-nums">{extractionStats.extractionsCompleted}</div>
                          <p className="mt-0.5 text-[12px] text-muted-foreground">{t('extraction', 'dashboardStatCompleted')}</p>
                      </div>
                      <div className="bg-card px-4 py-3">
                          <div className="text-xl font-semibold tabular-nums">{extractionStats.progressPercentage}%</div>
                          <p className="mt-0.5 text-[12px] text-muted-foreground">{t('extraction', 'dashboardStatAvgCompleteness')}</p>
                      </div>
                  </div>
              </CardContent>
          </Card>

          {/* Completeness distribution: 0% / 1–99% / 100% across all articles. */}
          <Card className="border-border/40 shadow-elev-popover">
              <CardHeader className="px-4 pt-4 pb-2">
                  <CardTitle className="text-[13px] font-medium">{t('extraction', 'dashboardDistributionTitle')}</CardTitle>
              </CardHeader>
              <CardContent className="px-4 pb-4 space-y-2.5">
                  <div
                      className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted"
                      role="img"
                      aria-label={t('extraction', 'dashboardDistributionTitle')}
                  >
                      {dashboardBuckets.map((b) =>
                          b.count > 0 ? (
                              <div key={b.key} className={b.bar} style={{width: `${b.widthPct}%`}}/>
                          ) : null,
                      )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                      {dashboardBuckets.map((b) => (
                          <div key={b.key} className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
                              <span className={`h-2 w-2 rounded-full ${b.dot}`} aria-hidden="true"/>
                              <span>{b.label}</span>
                              <span className="font-medium text-foreground tabular-nums">{b.count}</span>
                          </div>
                      ))}
                  </div>
              </CardContent>
          </Card>
      </div>
    );
  };

  const toolbarActions = (
    <>
      <IconButton
        label={t('extraction', 'exportButton')}
        onClick={() => setShowExportDialog(true)}
        disabled={listScope === null || articles.length === 0}
        data-testid="extraction-export-button"
        icon={<FileUp strokeWidth={1.5}/>}
      />
      <EngineGear projectId={projectId}/>
    </>
  );

    // Shown by the Worklist and Analysis tabs while the project has no active template.
  const noTemplateNotice = isManager ? (
      <ConfigureTemplateFirst onConfigureClick={() => setActiveTab('configuration')}/>
  ) : (
      <Card className="border-border/40 shadow-elev-popover rounded-md w-full">
          <CardContent className="pt-6 pb-6">
              <div className="flex items-start gap-3 text-[13px] text-muted-foreground">
                  <AlertCircle className="h-5 w-5 text-muted-foreground shrink-0 mt-0.5" strokeWidth={1.5}/>
                  <p>{t('extraction', 'configContactManagerToConfigure')}</p>
              </div>
      </CardContent>
    </Card>
  );

    // Render tab content (only when not loading templates)
  const renderTabContent = () => {
      if (templatesLoading) {
          return null;
      }
    switch (activeTab) {
      case 'extraction':
        return activeTemplate ? (
          <ScopedView
            projectId={projectId}
            selection={selection}
            templateId={activeTemplate.id}
            emptyActions={toolbarActions}
          >
            {(scope) => (
              <ArticleExtractionTable
                projectId={projectId}
                templateId={activeTemplate.id}
                scope={scope}
                toolbarActions={toolbarActions}
              />
            )}
          </ScopedView>
        ) : noTemplateNotice;

      case 'analysis':
        return activeTemplate ? (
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
        ) : noTemplateNotice;

      case 'dashboard':
        return activeTemplate ? (
          <ScopedView projectId={projectId} selection={selection} templateId={activeTemplate.id}>
            {() => renderDashboard()}
          </ScopedView>
        ) : (
          renderDashboard()
        );

      case 'configuration':
        return (
          <div className="flex min-h-0 flex-1 flex-col gap-4">
            {activeTemplate ? (
              // Dashboard regime: the page never scrolls — the grid card
              // absorbs the leftover height and scrolls internally. The
              // overflow-y-auto is the short-viewport escape hatch (zoom,
              // landscape phone, expanded instruction editor): when the
              // editor's FIXED rows outgrow the area, this column scrolls
              // instead of clipping controls unreachable — the chip and
              // tab chrome above stay fixed either way.
              <div className="min-h-0 flex-1 overflow-y-auto">{renderConfigurationBody()}</div>
            ) : (
              // No template yet: a plain content card; scroll the area.
              <div className="min-h-0 flex-1 overflow-y-auto pb-4">{renderConfigurationBody()}</div>
            )}
          </div>
        );
    }
  };

  /**
   * The active template changed to `templateId` — after a catalogue import,
   * a file import, or a Switch, from EITHER dialog instance (the one below
   * or the one inside TemplateConfigEditor). The dialog already refreshed
   * the project-template query, so this carries UI intent only: point at the
   * new row and land on Configuration. Server-side work published too,
   * possibly for a different template — hence the id-free `.all`
   * invalidation of the structure caches.
   */
  const handleActiveTemplateChanged = (templateId: string) => {
    // Every caller (catalogue import, file import, create-from-scratch, Switch)
    // changes WHICH template is active, so the list query is stale too —
    // `invalidateAfterImport` only covers the structure/status/run families.
    void invalidateProjectTemplates();
    void invalidateAfterImport();
    handleTabChange('configuration');
    setActiveTemplateId(templateId);
  };

  // The versioned-card side of the Configuration tab (everything BELOW the
  // project-regime chrome row).
  const renderConfigurationBody = () => {
    return activeTemplate ? (
          <TemplateConfigEditor
            // The key remounts the editor per template: the instruction draft,
            // selection and undo history must never carry across a switch.
            key={activeTemplate.id}
            projectId={projectId}
            templateId={activeTemplate.id}
            onActiveTemplateChanged={handleActiveTemplateChanged}
          />
        ) : (
            <ConfigureTemplateCards
                onCreateTemplate={() => setShowCreateCustomDialog(true)}
                onImportTemplate={() => setShowImportDialog(true)}
            />
        );
  };

  // `null` only while templates load (the page skeleton below owns that) or on
  // R18 step 1, where the page-level templates ErrorState is the one surface.
  const tabContent = renderTabContent();

    return (
        <div className="flex h-full min-h-0 flex-col">
            {/* The content region is flex-1: rendered empty, it would claim the
                whole height and push the templates ErrorState below to the
                bottom of the viewport. With nothing to show it is not rendered,
                so that ErrorState sits at the top. */}
            {(templatesLoading || tabContent !== null) && (
            <div className="flex min-h-0 flex-1 flex-col p-2">
                {templatesLoading ? (
                    <div className="space-y-4 px-0 py-2" aria-busy="true" aria-label={t('extraction', 'loadingTemplates')}>
                        <div className="flex items-center gap-2">
                            <Skeleton className="h-9 flex-1 max-w-sm"/>
                            <Skeleton className="h-4 w-24"/>
                        </div>
                        <div className="rounded-lg border border-border/40">
                            <div className="border-b border-border/40 px-4 py-2 flex gap-4">
                                <Skeleton className="h-4 w-[30%]"/>
                                <Skeleton className="h-4 w-[15%]"/>
                                <Skeleton className="h-4 w-[10%]"/>
                                <Skeleton className="h-4 w-[15%]"/>
                                <Skeleton className="h-4 w-[10%]"/>
                                <Skeleton className="h-4 w-[15%]"/>
                            </div>
                            {[1, 2, 3, 4, 5, 6].map((i) => (
                                <div key={i} className="flex gap-4 px-4 py-2 border-b border-border/40 last:border-b-0">
                                    <Skeleton className="h-4 flex-1 max-w-[30%]"/>
                                    <Skeleton className="h-4 w-[15%]"/>
                                    <Skeleton className="h-4 w-[10%]"/>
                                    <Skeleton className="h-4 w-[15%]"/>
                                    <Skeleton className="h-4 w-[10%]"/>
                                    <Skeleton className="h-8 w-20"/>
                </div>
                            ))}
                        </div>
          </div>
                ) : activeTab === 'extraction' || activeTab === 'configuration' ? (
                    <div className="flex min-h-0 flex-1 flex-col">{tabContent}</div>
                ) : (
                    <div className="min-h-0 flex-1 overflow-y-auto pb-4">{tabContent}</div>
                )}
            </div>
            )}

      {templatesError && (
        <ErrorState title={t('extraction', 'errorLoadTemplates')} message={templatesError}
          onRetry={() => void projectTemplatesQuery.refetch()} />
      )}

            {/* Dialog to import global template */}
      <ImportTemplateDialog
        projectId={projectId}
        open={showImportDialog}
        onOpenChange={setShowImportDialog}
        onActiveTemplateChanged={handleActiveTemplateChanged}
      />

            {/* Dialog to create custom template */}
      <CreateCustomTemplateDialog
        projectId={projectId}
        open={showCreateCustomDialog}
        onOpenChange={setShowCreateCustomDialog}
        // Creating deactivates the incumbent and publishes v1 server-side —
        // the same post-condition as an import, so it takes the same handler.
        onTemplateCreated={handleActiveTemplateChanged}
      />

      {/* Dialog to export extraction data as .xlsx (009-extraction-excel-export) */}
      {activeTemplate && listScope && (
        <HITLExportDialog
          open={showExportDialog}
          onOpenChange={setShowExportDialog}
          projectId={projectId}
          templates={[{id: activeTemplate.id, name: activeTemplate.name}]}
          currentListIds={articles.map((a) => a.id)}
          scope={listScope}
          isManager={isManager}
        />
      )}
    </div>
  );
}
