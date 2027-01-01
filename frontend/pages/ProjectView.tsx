import {useEffect, useRef, useState} from "react";
import {Link, useParams, useSearchParams} from "react-router";
import {useQueryClient} from "@tanstack/react-query";
import {loadProjectById, ProjectReadError, type ProjectReadFailure} from "@/services/projectsService";
import {OverviewTab} from "@/components/overview/OverviewTab";
import {ArticlesList} from "@/components/articles/ArticlesList";
import {ArticlesListSkeleton} from "@/components/articles/ArticlesListSkeleton";
import {PageSkeleton} from "@/components/layout/RouteSkeleton";
import type {ArticleSidePanelView} from "@/components/articles/ArticleSidePanel";
import {ArticlesPage} from "@/components/articles/ArticlesPage";
import {type ArticleSelection, ArticlesSplitShell} from "@/components/articles/ArticlesSplitShell";
import {ProtocolPage} from "@/components/protocol/ProtocolPage";
import {ProjectSettings} from "@/components/project/ProjectSettings";
import {ExtractionInterface} from "@/components/extraction/ExtractionInterface";
import {QualityAssessmentInterface} from "@/components/quality/QualityAssessmentInterface";
import {ScreeningTab} from "@/components/screening/ScreeningTab";
import {ErrorState} from "@/components/patterns/ErrorState";
import {useLibraryArticlesQuery} from "@/hooks/shared/useLibraryArticlesQuery";
import {useImportRunTracker, useSearchImportTracker} from "@/hooks/articles/usePubmedImport";
import {ReportingTab} from "@/components/reporting/ReportingTab";
import {SearchSection} from "@/components/search/SearchSection";
import type {ImportMethod} from "@/components/articles/ImportMenu";
import {PubMedImportDialog} from "@/components/articles/PubMedImportDialog";
import {ZoteroImportDialog} from "@/components/articles/ZoteroImportDialog";
import {RISImportDialog} from "@/components/articles/RISImportDialog";
import {useProject} from "@/contexts/ProjectContext";
import {ViewActive} from "@/contexts/ViewActiveContext";
import {t} from "@/lib/copy";
import {focusableUntilBlur, focusedOpener, returnFocus} from "@/lib/dialogOpener";
import {ARTICLES_VIEW_PARAM, articlesViewOf, FOCUS_SOURCES} from "@/lib/protocol/view";
import {invalidateProjectArticles} from "@/lib/query-keys/articles";
import {invalidateScreening} from "@/lib/query-keys/screening";

type ProjectLoad =
  | {status: 'loading'}
  | {status: 'ready'}
  | {status: 'failed'; kind: ProjectReadFailure};

export default function ProjectView() {
  const { projectId } = useParams<{ projectId: string }>();
    const [searchParams, setSearchParams] = useSearchParams();
    const queryClient = useQueryClient();

    // Use context for project state and navigation
  const { project, setProject: setContextProject, activeTab } = useProject();

  const [load, setLoad] = useState<ProjectLoad>({status: 'loading'});
  // The article list is its own query; the page renders it only after a
  // successful read, so a slow or failed read never looks like an empty project.
  const articlesQuery = useLibraryArticlesQuery(projectId || '');
  const refreshArticles = () => void invalidateProjectArticles(queryClient, projectId || '');
  // Generation counter: a project navigation bumps it so an in-flight load for
  // the previous projectId resolves into a no-op instead of overwriting the
  // current project's data (#110).
  const projectLoadRef = useRef(0);
    // Which import dialog is open; the three dialogs are mounted below. Declared
    // above the early returns (rules of hooks).
    const [importDialog, setImportDialog] = useState<ImportMethod | null>(null);
    const closeImportDialog = (open: boolean, method: ImportMethod) =>
        setImportDialog(open ? method : importDialog === method ? null : importDialog);
    const importOpener = useRef<HTMLElement | null>(null);
    // The tab's content is always there to take the focus when the opener is not.
    const content = useRef<HTMLDivElement>(null);
    const openImportDialog = (method: ImportMethod) => {
        importOpener.current = focusedOpener();
        setImportDialog(method);
    };
    const focusImportOpener = (event: Event) => returnFocus(event, importOpener.current, () => focusableUntilBlur(content.current));

    const closeArticleEditor = () => {
        setSearchParams(
            (prev) => {
                const next = new URLSearchParams(prev);
                next.delete('articleEditor');
                next.delete('articleId');
                next.delete('articleView');
                return next;
            },
            {replace: true}
        );
    };

    /** Puts an article form back in the URL, in place of what it names, and on screen. */
    const restoreArticleEditor = ({mode, articleId, view}: ArticleSelection) => {
        setSearchParams(
            (prev) => {
                const next = new URLSearchParams(prev);
                next.delete(ARTICLES_VIEW_PARAM);
                next.set('articleEditor', mode);
                if (articleId) next.set('articleId', articleId);
                else next.delete('articleId');
                next.set('articleView', view);
                return next;
            },
            {replace: true}
        );
    };

    const setArticleView = (view: ArticleSidePanelView) => {
        setSearchParams(
            (prev) => {
                const next = new URLSearchParams(prev);
                next.set('articleView', view);
                return next;
            },
            // replace: toggling the view is not a navigation step — without
            // this, Back walks through every toggle instead of leaving.
            {replace: true}
        );
    };

    const openArticleEditorAdd = () => {
        setSearchParams(
            (prev) => {
                const next = new URLSearchParams(prev);
                next.set('tab', 'articles');
                // The form is in the Articles view, whichever one was open.
                next.delete(ARTICLES_VIEW_PARAM);
                next.set('articleEditor', 'add');
                next.delete('articleId');
                return next;
            },
            {replace: false}
        );
    };

    const openSources = () => {
        setSearchParams((prev) => {
            const next = new URLSearchParams(prev);
            next.set(ARTICLES_VIEW_PARAM, 'sources');
            return next;
        }, {state: FOCUS_SOURCES});
    };

    const openArticleEditorEdit = (articleId: string) => {
        setSearchParams(
            (prev) => {
                const next = new URLSearchParams(prev);
                next.set('tab', 'articles');
                next.delete(ARTICLES_VIEW_PARAM);
                next.set('articleEditor', 'edit');
                next.set('articleId', articleId);
                return next;
            },
            {replace: false}
        );
    };

    useEffect(() => {
        // Checked here, not in the updater: the updater navigates whatever it returns, and that drops
        // the state the entry came with (the section a sidebar click asked for).
        const leftover = ['articleEditor', 'articleId', 'articleView'].some((key) => searchParams.get(key));
        if (activeTab !== 'articles' && leftover) {
            setSearchParams(
                (prev) => {
                    const next = new URLSearchParams(prev);
                    next.delete('articleEditor');
                    next.delete('articleId');
                    next.delete('articleView');
                    return next;
                },
                {replace: true}
            );
        }
    }, [activeTab, searchParams, setSearchParams]);

    useEffect(() => {
        if (activeTab !== 'articles') {
            return;
        }
        const mode = searchParams.get('articleEditor');
        const id = searchParams.get('articleId');
        if (mode === 'edit' && !id) {
            setSearchParams(
                (prev) => {
                    const next = new URLSearchParams(prev);
                    next.delete('articleEditor');
                    next.delete('articleId');
                    next.delete('articleView');
                    return next;
                },
                {replace: true}
            );
        }
    }, [activeTab, searchParams, setSearchParams]);

  // New project selected: show the spinner again instead of leaving the old
  // project's data on screen (#110). Adjusted during render so the effect
  // below never calls setState synchronously.
  const [prevProjectId, setPrevProjectId] = useState(projectId);
  if (projectId !== prevProjectId) {
    setPrevProjectId(projectId);
    if (projectId) setLoad({status: 'loading'});
  }

  const loadProject = async () => {
    if (!projectId) return;
    // Captured synchronously before the first await; both loaders read the same
    // post-bump value because the effect bumps once before calling them.
    const generation = projectLoadRef.current;
    const result = await loadProjectById(projectId);
    if (generation !== projectLoadRef.current) return;
    if (!result.ok) {
      setLoad({
        status: 'failed',
        kind: result.error instanceof ProjectReadError ? result.error.kind : 'failed',
      });
      return;
    }
    setContextProject(result.data);
    setLoad({status: 'ready'});
  };

  const retryProject = () => {
    projectLoadRef.current += 1;
    setLoad({status: 'loading'});
    queueMicrotask(() => void loadProject());
  };

  // A PubMed import outlives the tab that started it: its run is polled here, for
  // the whole project view, and its end (completed or failed; partial imports
  // are kept) reloads the article list. A search's import is followed the same way.
  useImportRunTracker(projectId || '', refreshArticles);
  useSearchImportTracker(projectId || '', refreshArticles);

  useEffect(() => {
    if (!projectId) return;
    // New project selected: bump the generation so any in-flight load for the
    // previous project resolves into a no-op (#110). The loaders run from a
    // microtask so all their setState calls happen in async callbacks.
    projectLoadRef.current += 1;
    queueMicrotask(() => {
      void loadProject();
    });
    return () => {
      // Invalidate in-flight loads on projectId change / unmount.
      projectLoadRef.current += 1;
    };
  }, [projectId]);

  if (load.status === 'loading') {
    return (
      <PageSkeleton label={t('project', 'viewLoading')} />
    );
  }

  if (load.status === 'failed' && load.kind === 'forbidden') {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-2 px-4 text-center">
        <h2 className="text-lg font-semibold text-foreground">{t('project', 'viewForbiddenTitle')}</h2>
        <p className="text-sm text-muted-foreground">{t('project', 'viewForbiddenBody')}</p>
        <Link to="/" className="mt-2 text-sm font-medium text-primary underline-offset-4 hover:underline">
          {t('project', 'viewBackToProjects')}
        </Link>
      </div>
    );
  }

  if (load.status === 'failed' && load.kind === 'failed') {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <ErrorState
          title={t('project', 'viewErrorTitle')}
          message={t('project', 'viewErrorMessage')}
          onRetry={retryProject}
        />
      </div>
    );
  }

  if (load.status === 'failed' || !project) {
    return (
      <div className="flex min-h-screen items-center justify-center">
        <p>{t('project', 'viewNotFound')}</p>
      </div>
    );
  }

    const articleEditorMode = searchParams.get('articleEditor');
    const editorArticleIdFromUrl = searchParams.get('articleId');
    const articleViewParam = searchParams.get('articleView');
    const articleView: ArticleSidePanelView =
        articleViewParam === 'document' || articleViewParam === 'related' ? articleViewParam : 'details';

    const articlesView = articlesViewOf(searchParams);
    // An import dialog belongs to Articles or to the overview, never to Sources.
    const onSources = activeTab === 'articles' && articlesView === 'sources';

    // Render content based on active tab
  const renderContent = () => {
    switch (activeTab) {
      case 'articles':
        return (
            <ArticlesPage
                key={projectId}
                view={articlesView}
                articles={
                    <ArticlesSplitShell
                        projectId={projectId || ''}
                        mode={
                            articleEditorMode === 'add'
                                ? 'add'
                                : articleEditorMode === 'edit' && editorArticleIdFromUrl
                                  ? 'edit'
                                  : null
                        }
                        articleId={articleEditorMode === 'edit' ? editorArticleIdFromUrl : null}
                        view={articleView}
                        onViewChange={setArticleView}
                        onSelectArticle={openArticleEditorEdit}
                        onDismiss={closeArticleEditor}
                        onRestore={restoreArticleEditor}
                        onComplete={() => {
                            refreshArticles();
                            closeArticleEditor();
                        }}
                        list={({onArticleClick}) => {
                            if (articlesQuery.data === undefined) {
                                return articlesQuery.isError ? (
                                    <ErrorState
                                        title={t('articles', 'loadErrorTitle')}
                                        message={t('articles', 'loadErrorMessage')}
                                        onRetry={() => void articlesQuery.refetch()}
                                    />
                                ) : (
                                    <ArticlesListSkeleton/>
                                );
                            }
                            return (
                                <ArticlesList
                                    articles={articlesQuery.data}
                                    onArticleClick={onArticleClick}
                                    projectId={projectId || ''}
                                    onArticlesChange={refreshArticles}
                                    onOpenImport={openImportDialog}
                                    onOpenAddArticle={openArticleEditorAdd}
                                    onOpenSources={openSources}
                                />
                            );
                        }}
                    />
                }
                sources={<SearchSection projectId={projectId || ''}/>}
            />
        );

      case 'extraction':
        return <ExtractionInterface projectId={projectId || ''} />;

      case 'quality':
        return <QualityAssessmentInterface projectId={projectId || ''} />;

      case 'protocol':
        return <ProtocolPage key={projectId} projectId={projectId || ''} projectName={project.name} />;

      case 'settings':
        return <ProjectSettings projectId={projectId || ''} />;

      case 'overview':
        return (
            <OverviewTab
                projectId={projectId || ''}
                projectName={project.name}
                onOpenImport={openImportDialog}
                onOpenAddArticle={openArticleEditorAdd}
            />
        );

      case 'screening':
        return <ScreeningTab projectId={projectId || ''} />;

      case 'prisma':
        return <ReportingTab projectId={projectId || ''} />;

      default:
        return null;
    }
  };

  // An import adds articles to the project: the list and every screening read refetch.
  const onImportComplete = () => {
    refreshArticles();
    void invalidateScreening(queryClient, projectId || '');
  };

  return (
      <div className="h-full bg-background flex flex-col">
      <div
          ref={content}
          className="flex-1 overflow-y-auto print:overflow-visible focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
      >
          {renderContent()}
      </div>

          <ViewActive value={!onSources}>
            {/* Mounted only while open: it reads the member role, which no other tab needs. */}
            {importDialog === 'pubmed' && (
                <PubMedImportDialog
                    open
                    onOpenChange={(open) => closeImportDialog(open, 'pubmed')}
                    onCloseAutoFocus={focusImportOpener}
                    projectId={projectId || ''}
                />
            )}
            <ZoteroImportDialog
                open={importDialog === 'zotero'}
                onOpenChange={(open) => closeImportDialog(open, 'zotero')}
                onCloseAutoFocus={focusImportOpener}
                projectId={projectId || ''}
                onImportComplete={onImportComplete}
            />
            <RISImportDialog
                open={importDialog === 'ris'}
                onOpenChange={(open) => closeImportDialog(open, 'ris')}
                onCloseAutoFocus={focusImportOpener}
                projectId={projectId || ''}
                onImportComplete={onImportComplete}
            />
          </ViewActive>
    </div>
  );
}
