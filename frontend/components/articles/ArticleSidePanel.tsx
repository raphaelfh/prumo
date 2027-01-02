/**
 * The docked article panel in the Articles tab.
 *
 * Shows EITHER the article's document (PDF or the markdown reader — the
 * viewer owns that switch) OR its fields: a form for whoever may change them,
 * plain text for everybody else. Owns only the strip and the switch.
 */
import {useId, useState, type Ref} from 'react';

import {ArticleForm, type ArticleFormHandle} from '@/components/articles/ArticleForm';
import {ArticleDetails} from '@/components/articles/ArticleDetails';
import {ArticleDocumentsBody} from '@/components/articles/ArticleDocumentsBody';
import {ArticleFormLoadingState} from '@/components/articles/ArticleFormHeader';
import {ArticleViewButton} from '@/components/articles/ArticleViewButton';
import {RelatedPublicationsPanel} from '@/components/articles/RelatedPublicationsPanel';
import {RunPdfContent} from '@/components/runs/RunPdfContent';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {canEditArticles} from '@/types/project';

export type ArticleSidePanelView = 'details' | 'document' | 'related';

export interface ArticleSidePanelProps {
  projectId: string;
  /** 'add' has no article yet; 'edit' always carries articleId. */
  mode: 'add' | 'edit';
  articleId?: string;
  view: ArticleSidePanelView;
  onViewChange: (view: ArticleSidePanelView) => void;
  onDismiss: () => void;
  onComplete: () => void;
  /** The form holds unsaved edits: it stays, out of sight, while another view shows. */
  dirty: boolean;
  onDirtyChange: (dirty: boolean) => void;
  formRef: Ref<ArticleFormHandle>;
}

export function ArticleSidePanel({
  projectId,
  mode,
  articleId,
  view,
  onViewChange,
  onDismiss,
  onComplete,
  dirty,
  onDirtyChange,
  formRef,
}: ArticleSidePanelProps) {
  // Add mode does not put the new id in the URL (that would remount the form
  // and destroy its staged files), so the form hands it to us directly.
  const [createdId, setCreatedId] = useState<string | null>(null);
  const documentHintId = useId();
  // Changing an article or its files needs a reviewer-capable role; everybody else reads it.
  const {role, loading} = useProjectMemberRole(projectId);
  const canEdit = canEditArticles(role);

  const effectiveArticleId = articleId ?? createdId ?? undefined;
  const documentAvailable = Boolean(effectiveArticleId);
  // The panel decides its own body defensively: `view` is host-driven and can
  // still say 'document' right after switching to add mode (articleId cleared,
  // view untouched) — falling back to 'details' here avoids stranding the user
  // on a dead "Add file" button gated behind an article id that doesn't exist yet.
  const effectiveView = documentAvailable ? view : 'details';

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="article-side-panel">
      {/* Show/hide is the pinned panel toggle's job (ArticlesSplitShell, ⌘⇧B); the
          strip carries only the view switch. */}
      <div className="flex h-8 shrink-0 items-center border-b border-border/40 px-2">
        <div className="flex items-center gap-0.5" role="group">
          <ArticleViewButton
            active={view === 'details'}
            onClick={() => onViewChange('details')}
            label={t('articles', 'panelViewDetails')}
          />
          <ArticleViewButton
            active={effectiveView === 'document'}
            onClick={() => {
              if (!documentAvailable) return;
              onViewChange('document');
            }}
            label={t('articles', 'panelViewDocument')}
            disabled={!documentAvailable}
            title={documentAvailable ? undefined : t('articles', 'panelViewDocumentAfterSave')}
            describedById={documentAvailable ? undefined : documentHintId}
          />
          <ArticleViewButton
            active={effectiveView === 'related'}
            onClick={() => {
              if (!documentAvailable) return;
              onViewChange('related');
            }}
            label={t('articles', 'panelViewRelated')}
            disabled={!documentAvailable}
            title={documentAvailable ? undefined : t('articles', 'panelViewDocumentAfterSave')}
            describedById={documentAvailable ? undefined : documentHintId}
          />
          {!documentAvailable && (
            <span id={documentHintId} className="sr-only">
              {t('articles', 'panelViewDocumentAfterSave')}
            </span>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {canEdit && (effectiveView === 'details' || dirty) && (
          <div hidden={effectiveView !== 'details'} className="h-full">
            <ArticleForm
              key={mode === 'add' ? 'add' : articleId}
              formRef={formRef}
              mode={mode}
              projectId={projectId}
              articleId={articleId}
              onDismiss={onDismiss}
              onComplete={onComplete}
              onDirtyChange={onDirtyChange}
              onArticleCreated={setCreatedId}
            />
          </div>
        )}
        {!canEdit && effectiveView === 'details' && (
          loading ? (
            <ArticleFormLoadingState />
          ) : articleId ? (
            <ArticleDetails key={articleId} articleId={articleId} />
          ) : (
            <p className="p-4 text-[13px] text-muted-foreground">{t('articles', 'viewerCannotAdd')}</p>
          )
        )}
        {effectiveView === 'related' && (
          <RelatedPublicationsPanel projectId={projectId} articleId={effectiveArticleId as string} />
        )}
        {effectiveView === 'document' && (
          <ArticleDocumentsBody projectId={projectId} articleId={effectiveArticleId as string} canAttach={canEdit}>
            {() => <RunPdfContent articleId={effectiveArticleId as string} projectId={projectId}/>}
          </ArticleDocumentsBody>
        )}
      </div>
    </div>
  );
}
