/**
 * Reporting > Audit log (managers): who did what through a connected client or
 * an AI pass, newest first. The rows carry no payload by construction; an
 * error code is a tooltip plus visually hidden text on the outcome, never a visible column.
 * Export downloads the whole log through the authenticated client.
 */
import {useId, useState} from 'react';
import {ChevronLeft, ChevronRight, Download} from 'lucide-react';
import {toast} from 'sonner';

import {ErrorState} from '@/components/patterns/ErrorState';
import {IconButton} from '@/components/patterns/IconButton';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {useAuditExport, useAuditPage} from '@/hooks/reporting/useAuditPage';
import {ApiError} from '@/integrations/api/client';
import {useProject} from '@/contexts/ProjectContext';
import {t} from '@/lib/copy';
import {triggerDownload} from '@/lib/download';
import {formatTimestamp} from '@/lib/format-date';
import {projectFileName} from '@/lib/projectSlug';
import type {AuditEntryRead, AuditExportFormat} from '@/services/reportingService';

function who(entry: AuditEntryRead): string {
  const name = entry.actor_name ?? t('reporting', 'unknownMember');
  return entry.via ? t('reporting', 'viaClient').replace('{{who}}', name).replace('{{client}}', entry.via) : name;
}

/** The kind of a model call that has a name of its own; any other action is shown as stored. */
function action(entry: AuditEntryRead): string {
  return entry.source === 'ai' && entry.action === 'suggest' ? t('reporting', 'actionSuggest') : entry.action;
}

function usage(entry: AuditEntryRead): string | null {
  if (entry.source !== 'ai' || entry.prompt_tokens === null || entry.completion_tokens === null) return null;
  return t('reporting', 'usageTokens')
    .replace('{{prompt}}', entry.prompt_tokens.toLocaleString('en-US'))
    .replace('{{completion}}', entry.completion_tokens.toLocaleString('en-US'));
}

export function AuditLogView({projectId}: {projectId: string}) {
  const [page, setPage] = useState(0);
  const query = useAuditPage(projectId, page);
  const exporter = useAuditExport(projectId);
  const headingId = useId();
  const {project} = useProject();

  if (query.isPending) {
    return (
      <section aria-busy="true" aria-label={t('reporting', 'auditLoading')} className="flex flex-col gap-2 p-4">
        <Skeleton className="h-8 w-full" />
        <Skeleton className="h-48 w-full" />
      </section>
    );
  }
  if (query.isError) {
    return <ErrorState message={t('reporting', 'auditError')} onRetry={() => void query.refetch()} />;
  }

  const {items, total, limit, offset} = query.data;
  const startExport = (format: AuditExportFormat) =>
    exporter.mutate(format, {
      onSuccess: ({blob, filename}) => triggerDownload(blob, projectFileName(project?.name, filename)),
      onError: (error) =>
        toast.error(
          error instanceof ApiError && error.code === 'AUDIT_EXPORT_TOO_LARGE'
            ? t('reporting', 'auditExportTooLarge')
            : t('reporting', 'auditExportError'),
        ),
    });

  return (
    <section aria-labelledby={headingId} className="mx-auto flex w-full max-w-5xl flex-col gap-3 px-4 py-6">
      <div className="flex items-center justify-between gap-2">
        <h2 id={headingId} className="text-sm font-semibold text-foreground">
          {t('reporting', 'auditTitle')}
        </h2>
        <div className="flex gap-1">
          <Button variant="ghost" size="sm" disabled={exporter.isPending} onClick={() => startExport('csv')}>
            <Download className="h-4 w-4" aria-hidden="true" />
            {t('reporting', 'exportCsv')}
          </Button>
          <Button variant="ghost" size="sm" disabled={exporter.isPending} onClick={() => startExport('json')}>
            <Download className="h-4 w-4" aria-hidden="true" />
            {t('reporting', 'exportJson')}
          </Button>
        </div>
      </div>
      <p className="text-[13px] text-muted-foreground">{t('reporting', 'auditScope')}</p>
      {items.length === 0 ? (
        <p className="px-4 py-12 text-center text-sm font-medium text-foreground">{t('reporting', 'auditEmpty')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[13px]">
            <thead>
              <tr className="border-b border-border/50 text-left text-muted-foreground">
                <th scope="col" className="px-2 py-1 font-medium">{t('reporting', 'columnWhen')}</th>
                <th scope="col" className="px-2 py-1 font-medium">{t('reporting', 'columnWho')}</th>
                <th scope="col" className="px-2 py-1 font-medium">{t('reporting', 'columnAction')}</th>
                <th scope="col" className="px-2 py-1 font-medium">{t('reporting', 'columnOutcome')}</th>
                <th scope="col" className="px-2 py-1 font-medium">{t('reporting', 'columnTarget')}</th>
                <th scope="col" className="px-2 py-1 font-medium">{t('reporting', 'columnModel')}</th>
                <th scope="col" className="px-2 py-1 font-medium">{t('reporting', 'columnUsage')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((entry) => (
                <tr key={entry.id} className="border-b border-border/30">
                  <td className="whitespace-nowrap px-2 py-1 tabular-nums">{formatTimestamp(entry.occurred_at)}</td>
                  <td className="px-2 py-1">{who(entry)}</td>
                  <td className="px-2 py-1">{action(entry)}</td>
                  <td className="px-2 py-1" title={entry.error_code ?? undefined}>
                    {entry.outcome}
                    {entry.error_code && <span className="sr-only">{entry.error_code}</span>}
                  </td>
                  <td className="px-2 py-1">{entry.target_label}</td>
                  <td className="whitespace-nowrap px-2 py-1">{entry.model}</td>
                  <td className="whitespace-nowrap px-2 py-1 tabular-nums">{usage(entry)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {/* An empty page past the first (the log shrank) keeps its pager, so the user can always step back. */}
      {(items.length > 0 || page > 0) && (
        <div className="flex items-center justify-end gap-2">
          {items.length > 0 && (
            <span className="text-[12px] tabular-nums text-muted-foreground">
              {t('reporting', 'pageRange')
                .replace('{{from}}', String(offset + 1))
                .replace('{{to}}', String(offset + items.length))
                .replace('{{total}}', String(total))}
            </span>
          )}
          <IconButton
            label={t('reporting', 'previousPage')}
            icon={<ChevronLeft strokeWidth={1.5} />}
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          />
          <IconButton
            label={t('reporting', 'nextPage')}
            icon={<ChevronRight strokeWidth={1.5} />}
            disabled={offset + limit >= total}
            onClick={() => setPage(page + 1)}
          />
        </div>
      )}
    </section>
  );
}
