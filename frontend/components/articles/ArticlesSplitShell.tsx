/**
 * Articles tab: the table on the left, the article panel on the right.
 *
 * The layout, the panel toggle and its shortcuts live in
 * `ListDetailSplitShell`; this file owns the article panel, what leaving its
 * unsaved edits asks (`useLeaveGuard`) and the selection edge.
 *
 * State split: the URL ASKS for an article and a view (the props below); the
 * shell HOLDS the ones it draws, and whether the panel is expanded. While its
 * own page view is shown it follows the URL, unless that would drop typed edits:
 * then it puts the held article back (`onRestore`) and asks. While the page view
 * is hidden (Sources) it does not look at the URL, and on return to an address
 * that names no article it writes the held one back.
 *
 * `panelOpen` cannot be `useState(hasSelection)` (mount-only): "Add article"
 * reaches this shell via ProjectView -> URL mode=add, never through
 * `onArticleClick`, so a mount-time snapshot would leave the add form
 * unreachable once the shell is already on screen. Instead the panel opens
 * when another selection is followed —
 * that also means collapsing the panel while a selection stays active does
 * NOT get undone by an unrelated re-render.
 */
import {type ReactNode, useEffect, useEffectEvent, useRef, useState} from 'react';
import {useLocation} from 'react-router';

import type {ArticleFormHandle} from '@/components/articles/ArticleForm';
import {
  ArticleSidePanel,
  type ArticleSidePanelView,
} from '@/components/articles/ArticleSidePanel';
import {ListDetailSplitShell} from '@/components/layout/ListDetailSplitShell';
import {useViewActive} from '@/contexts/ViewActiveContext';
import {useIsPhone} from '@/hooks/use-mobile';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {staysInSection} from '@/lib/projectSection';
import type {SaveOutcome} from '@/stores/leaveGuard';
import {canEditArticles} from '@/types/project';

interface ArticlesSplitShellListApi {
  /** Row click: opens the panel on that article. */
  onArticleClick: (id: string) => void;
}

/** One article form: which article, and which side of it. */
export interface ArticleSelection {
  mode: 'add' | 'edit';
  articleId: string | null;
  view: ArticleSidePanelView;
}

/** Another one means another mode or article; the view alone does not make it another. */
const keyOf = (selection: ArticleSelection | null) =>
  selection ? `${selection.mode}:${selection.articleId ?? ''}` : '';

export interface ArticlesSplitShellProps {
  list: (api: ArticlesSplitShellListApi) => ReactNode;
  projectId: string;
  mode: 'add' | 'edit' | null;
  articleId: string | null;
  view: ArticleSidePanelView;
  onViewChange: (view: ArticleSidePanelView) => void;
  onSelectArticle: (id: string) => void;
  onDismiss: () => void;
  onComplete: () => void;
  /** Writes this selection in the URL, in place of the one there. */
  onRestore: (selection: ArticleSelection) => void;
}

export function ArticlesSplitShell({
  list,
  projectId,
  mode,
  articleId,
  view,
  onViewChange,
  onSelectArticle,
  onDismiss,
  onComplete,
  onRestore,
}: ArticlesSplitShellProps) {
  const active = useViewActive();
  const asked: ArticleSelection | null =
    mode === 'add' ? {mode, articleId: null, view} : mode === 'edit' && articleId ? {mode, articleId, view} : null;
  const [held, setHeld] = useState(asked);
  const hasSelection = held !== null;
  // Open on mount when the URL already carries a selection (deep link, reload).
  const [panelOpen, setPanelOpen] = useState(hasSelection);
  const phone = useIsPhone();
  const [dirty, setDirty] = useState(false);
  const formRef = useRef<ArticleFormHandle>(null);
  const {pathname} = useLocation();
  const {role} = useProjectMemberRole(projectId);

  const save = async (): Promise<SaveOutcome> => {
    const outcome = (await formRef.current?.save()) ?? 'saved';
    // What stands in the way is in the form: bring it back from under Sources or another side of the article.
    if (outcome !== 'saved' && held && (!active || held.view !== 'details')) onRestore({...held, view: 'details'});
    return outcome;
  };
  // Both views of the Articles page keep the form, whatever article the address names: the shell asks about that itself.
  const ask = useLeaveGuard(dirty, (to) => staysInSection(to, pathname, 'articles'), {
    save: canEditArticles(role) ? save : undefined,
  });

  // The request that was refused, until the held article is back in the URL: asked about once.
  const [refused, setRefused] = useState<{key: string; to: ArticleSelection | null; asks: boolean} | null>(null);
  const [wasActive, setWasActive] = useState(active);
  if (wasActive !== active) setWasActive(active);
  // Adjusted during render, so no frame shows the new selection with the old panel.
  if (active) {
    const request = keyOf(asked);
    if (request === keyOf(held)) {
      if (refused !== null) setRefused(null);
      if (asked && asked.view !== held?.view) setHeld(asked);
    } else if (request !== refused?.key) {
      if (!wasActive && asked === null) {
        // Back from Sources by an address that names no article: nobody closed this one.
        setRefused({key: request, to: null, asks: false});
      } else if (dirty) {
        setRefused({key: request, to: asked, asks: true});
      } else {
        // Without edits there is nothing to ask. "Add article" routes straight to mode=add. A panel
        // the user collapsed stays collapsed while the selection does not change.
        setHeld(asked);
        setRefused(null);
        if (asked) setPanelOpen(true);
      }
    }
  }
  const putBack = useEffectEvent(() => {
    if (held) onRestore(held);
    if (!refused?.asks) return;
    const {to} = refused;
    ask(() => {
      setDirty(false);
      if (to) onRestore(to);
      else onDismiss();
    });
  });
  useEffect(() => {
    if (refused !== null) putBack();
  }, [refused]);

  // On a phone the panel covers the list, so it closes the moment it has nothing
  // to show; elsewhere an empty one stays open beside the list.
  const coversForNothing = phone && !hasSelection;
  const [coveredForNothing, setCoveredForNothing] = useState(coversForNothing);
  if (coveredForNothing !== coversForNothing) {
    setCoveredForNothing(coversForNothing);
    if (coversForNothing) setPanelOpen(false);
  }

  // The shell's own moves clear `dirty` before the URL changes: they were asked about already, and the
  // form that goes never calls onDirtyChange(false).
  const selectArticle = (id: string) => {
    setPanelOpen(true);
    if (id !== held?.articleId) setDirty(false);
    onSelectArticle(id);
  };
  // The form closes itself. A save outlives the render that sent it, and may end under Sources: it goes to
  // the latest handler, which writes the address of now. There the URL is not looked at, so the form goes here too.
  const closeForm = (how: 'dismiss' | 'complete') => {
    setDirty(false);
    if (!active) setHeld(null);
    if (how === 'complete') onComplete();
    else onDismiss();
  };
  const latestCloseForm = useRef(closeForm);
  useEffect(() => {
    latestCloseForm.current = closeForm;
  });

  const handleArticleClick = (id: string) => {
    // Only a genuine swap is guarded: re-clicking the open article is a no-op,
    // and nagging there would make the guard feel broken.
    if (id === held?.articleId) selectArticle(id);
    else ask(() => selectArticle(id));
  };

  const collapsePanel = () => {
    setPanelOpen(false);
    // Nothing left to lose once the panel is gone: an un-cleared `dirty`
    // would nag about edits that no longer exist on the next row click.
    setDirty(false);
    // On a phone this is "Back to list": the selection goes too, or "Add article"
    // would route to the one already there and open nothing.
    if (phone && hasSelection) onDismiss();
  };

  const listApi: ArticlesSplitShellListApi = {
    onArticleClick: handleArticleClick,
  };

  const panelBody = held ? (
    <ArticleSidePanel
      projectId={projectId}
      mode={held.mode}
      articleId={held.articleId ?? undefined}
      view={held.view}
      onViewChange={onViewChange}
      onDismiss={() => latestCloseForm.current('dismiss')}
      onComplete={() => latestCloseForm.current('complete')}
      dirty={dirty}
      onDirtyChange={setDirty}
      formRef={formRef}
    />
  ) : (
    <div className="flex h-full flex-col items-center justify-center gap-1 px-6 text-center">
      <p className="text-[13px] font-medium">{t('articles', 'panelPlaceholderTitle')}</p>
      <p className="text-[12px] text-muted-foreground">
        {t('articles', 'panelPlaceholderBody')}
      </p>
    </div>
  );

  return (
    <ListDetailSplitShell
      list={list(listApi)}
      panel={panelBody}
      panelOpen={panelOpen}
      // Opening is never guarded: nothing to lose.
      onPanelOpenChange={(open) => (open ? setPanelOpen(true) : ask(collapsePanel))}
      idPrefix="articles-shell"
      toggleLabel={t('articles', 'panelToggle')}
    />
  );
}
