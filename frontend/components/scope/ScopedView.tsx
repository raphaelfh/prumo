import type {ReactNode} from 'react';
import {Link} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {ScopeSelector} from '@/components/scope/ScopeSelector';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {useExportPreview} from '@/hooks/extraction/useExportPreview';
import type {ScopeSelection} from '@/hooks/shared/useScopeSelection';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import type {ListScope} from '@/lib/scope';

type Ready = Extract<ScopeSelection, {status: 'ready'}>;

interface ScopedViewProps {
  projectId: string;
  selection: ScopeSelection;
  /** The tool whose exportable results the count line reports; omit to hide that figure. */
  templateId?: string;
  /** Toolbar actions that stay reachable when an empty included set hides the list. */
  emptyActions?: ReactNode;
  children: (scope: ListScope) => ReactNode;
}

function ScopeBar({projectId, selection, templateId, isManager}: {
  projectId: string;
  selection: Ready;
  templateId?: string;
  isManager: boolean;
}) {
  const preview = useExportPreview(
    projectId,
    templateId
      ? {template_id: templateId, mode: 'consensus', scope: selection.scope, article_ids: [], include_omitted: false}
      : null,
  );
  const count = selection.count === 1
    ? t('scope', 'reportCountOne')
    : t('scope', 'reportCount').replace('{{n}}', String(selection.count));
  const exportable = preview.data
    ? ` · ${t('scope', 'exportableCount').replace('{{m}}', String(preview.data.exportable_count))}`
    : '';
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-2 py-1">
      <ScopeSelector
        value={selection.scope}
        onChange={selection.setScope}
        includedDisabled={selection.unconfigured}
        externalAvailable={selection.externalSelected > 0}
        describedBy={selection.unconfigured ? 'scope-note' : undefined}
      />
      <span className="text-[12px] tabular-nums text-muted-foreground">{`${count}${exportable}`}</span>
      {selection.unconfigured && (
        <span id="scope-note" className="text-[12px] text-muted-foreground">
          {t('scope', 'unconfiguredNote')}{' '}
          {isManager && (
            <Link className="inline-flex items-center underline [@media(pointer:coarse)]:min-h-11" to={`/projects/${projectId}?tab=screening&screeningTab=settings`}>
              {t('scope', 'unconfiguredLink')}
            </Link>
          )}
        </span>
      )}
    </div>
  );
}

/** Wraps a list or dashboard: the scope bar, plus the scope read's loading, error and empty states. */
export function ScopedView({projectId, selection, templateId, emptyActions, children}: ScopedViewProps) {
  const {isManager} = useProjectMemberRole(projectId);
  if (selection.status === 'loading') {
    return (
      <div role="status" aria-busy="true" aria-label={t('scope', 'loading')} className="space-y-2 p-2">
        <Skeleton className="h-6 w-72" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (selection.status === 'error') {
    return (
      <div className="flex flex-col items-center">
        <ErrorState
          title={t('scope', 'errorTitle')}
          message={selection.forbidden ? t('scope', 'forbiddenBody') : t('scope', 'errorBody')}
          onRetry={selection.retry}
        />
        {selection.canShowAll && (
          <Button variant="link" onClick={selection.showAll}>{t('scope', 'showAll')}</Button>
        )}
      </div>
    );
  }
  const empty = selection.scope === 'included' && selection.count === 0;
  const externalEmpty = selection.scope === 'external' && selection.count === 0;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <ScopeBar projectId={projectId} selection={selection} templateId={templateId} isManager={isManager} />
      {externalEmpty ? (
        <div className="flex flex-col items-center gap-2 px-4 py-16 text-center">
          <h3 className="text-[15px] font-medium">{t('scope', 'externalEmptyTitle')}</h3>
          <p className="max-w-sm text-[13px] text-muted-foreground">{t('scope', 'externalEmptyBody')}</p>
          {isManager && (
            <p className="max-w-sm text-[13px] text-muted-foreground">{t('scope', 'externalEmptyManagerHint')}</p>
          )}
          <Button variant="outline" onClick={() => selection.setScope('all')}>{t('scope', 'showAllReports')}</Button>
        </div>
      ) : empty ? (
        <div className="flex flex-col items-center gap-2 px-4 py-16 text-center">
          {emptyActions && <div className="flex items-center gap-2">{emptyActions}</div>}
          <h3 className="text-[15px] font-medium">{t('scope', 'emptyTitle')}</h3>
          <p className="max-w-sm text-[13px] text-muted-foreground">{t('scope', 'emptyBody')}</p>
          {selection.awaitingFullText > 0 && (
            <p className="text-[13px] text-muted-foreground">
              {t('scope', 'emptyAwaiting').replace('{{n}}', String(selection.awaitingFullText))}
            </p>
          )}
          <Button variant="outline" onClick={() => selection.setScope('all')}>{t('scope', 'showAll')}</Button>
        </div>
      ) : (
        children(selection.scope)
      )}
    </div>
  );
}
