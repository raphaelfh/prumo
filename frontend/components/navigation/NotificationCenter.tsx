/**
 * Notification Center - Notifications in the Topbar
 *
 * Minimal professional component to show notifications for:
 * - Background jobs (Zotero imports, etc)
 * - System alerts
 * - Important updates
 */

import {useEffect, useMemo, useState} from 'react';
import {Bell, CheckCircle2, Clock, Download, Loader2, X, XCircle} from 'lucide-react';
import {Button, buttonVariants} from '@/components/ui/button';
import {IconButton} from '@/components/patterns/IconButton';
import {Badge} from '@/components/ui/badge';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {ScrollArea} from '@/components/ui/scroll-area';
import {Progress} from '@/components/ui/progress';
import {countUnreadJobs, selectRecentJobs, useBackgroundJobs} from '@/stores/useBackgroundJobs';
import {useBackgroundJobPolling} from '@/hooks/useBackgroundJobPolling';
import {agentOriginLabel, stopCodeMessage} from '@/components/extraction/batch/aiBatchCopy';
import {engineProblemAction} from '@/stores/engineProblem';
import {useAiBatchJobSync} from '@/hooks/useAiBatchJobSync';
import {useCancelBatch} from '@/hooks/extraction/useExtractionBatches';
import {BatchDetailsSheet} from '@/components/extraction/batch/BatchDetailsSheet';
import {cn} from '@/lib/utils';
import {toast} from 'sonner';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import type {
    AiBatchJob,
    ArticlesExportJob,
    BackgroundJob,
    ExtractionExportJob,
    ZoteroImportJob,
} from '@/types/background-jobs';
import {t, tn} from '@/lib/copy';
import {extractionExportErrorText} from '@/lib/extraction-export-errors';
import {downloadFromUrl} from '@/lib/download';
import {
    isExportGone,
    isExportReadFinal,
    readExportJob,
    readExportLink,
    type ExportJob,
} from '@/services/exportJobService';

interface NotificationCenterProps {
  /** Narrow run header: the bell lives in the kebab. The component stays mounted (it
   *  owns the job polling and completion toasts) but its trigger is an invisible anchor
   *  and the kebab's "Notifications" item opens it through `open`. */
  folded?: { open: boolean; onOpenChange: (open: boolean) => void };
}

export function NotificationCenter({folded}: NotificationCenterProps = {}) {
  const navigate = useGuardedNavigate();
  const [ownOpen, setOwnOpen] = useState(false);
  const open = folded ? folded.open : ownOpen;
  const setOpen = folded ? folded.onOpenChange : setOwnOpen;
  const [batchIdForSheet, setBatchIdForSheet] = useState<string | null>(null);
    const {jobs, removeJob, clearCompletedJobs, updateJob, lastReadAt, markAllRead} = useBackgroundJobs();

  useAiBatchJobSync();
  const cancelBatch = useCancelBatch();
  const handleCancelBatch = (batchId: string) => cancelBatch.mutate(batchId);

  // Derive from the reactive `jobs` (not the store getter): the React
  // Compiler tracks deps from the callback body, so the callback MUST
  // reference `jobs` or the memo is treated as stale and the bell misses
  // jobs added in-session (the async-export "never downloads" incident).
  const recentJobs = useMemo(() => selectRecentJobs(jobs, 20), [jobs]);

    useEffect(() => {
        let isInFlight = false;
        let isDisposed = false;

        const tick = async () => {
            if (isInFlight || isDisposed) return;
            isInFlight = true;
            const exportJobs = useBackgroundJobs
                .getState()
                .jobs.filter(isExportJob)
                .filter((job) => job.status === 'pending' || job.status === 'running');

            await Promise.all(
                exportJobs.map(async (job) => {
                    const read = await readExportJob(job);
                    if (!read.ok) {
                        // A lost connection loses no export: the next read asks again.
                        if (!isExportReadFinal(read.error)) return;
                        updateJob(job.id, {
                            status: 'failed',
                            completedAt: Date.now(),
                            error: isExportGone(read.error) ? t('navigation', 'exportExpired') : read.error.message,
                        });
                        return;
                    }
                    const status = read.data;
                    const ended = ['completed', 'failed', 'cancelled'].includes(status.status);
                    updateJob(job.id, {
                        status: status.status === 'pending' ? 'running' : status.status,
                        startedAt: job.startedAt ?? Date.now(),
                        completedAt: ended ? Date.now() : undefined,
                        error: status.error,
                        progress: status.progress
                            ? {
                                phase: status.progress.stage,
                                current: status.progress.current,
                                total: status.progress.total,
                                message: status.progress.stage,
                            }
                            : undefined,
                        stats: status.skipped_files?.length ? {skipped: status.skipped_files.length} : undefined,
                    });
                }),
            );
            isInFlight = false;
        };

        void tick();
        const id = setInterval(() => {
            void tick();
        }, 2500);
        return () => {
            isDisposed = true;
            clearInterval(id);
        };
    }, [updateJob]);

  /** The link is asked at the click, as the one of the last read may be too old. */
  const downloadExport = async (job: ExportJob) => {
    const link = await readExportLink(job);
    if (!link.ok) {
      toast.error(t('navigation', 'exportDownloadFailed'));
      return;
    }
    // Downloaded from here or from the message, or gone: the message has nothing more to say.
    toast.dismiss(job.id);
    if (link.data === 'expired') {
      // The card says it from now on, and a job that fails says so in a message.
      updateJob(job.id, {status: 'failed', error: t('navigation', 'exportExpired')});
      return;
    }
    downloadFromUrl(link.data.url);
  };

    // Observe job status transitions to surface completion/failure toasts.
  useBackgroundJobPolling({
    onJobComplete: (job) => {
      if (job.type === 'ai-batch') {
        const batchJob = job as AiBatchJob;
        const needsAttention = batchJob.metadata.counts.needs_attention > 0;
        if (needsAttention) {
          toast.warning(
            t('aiBatch', 'bellNeedsAttention').replace(
              '{{n}}',
              String(batchJob.metadata.counts.needs_attention),
            ),
            {
              action: {
                label: t('aiBatch', 'bellDetails'),
                onClick: () => setBatchIdForSheet(batchJob.metadata.batchId),
              },
            },
          );
        } else {
          toast.success(
            t('aiBatch', 'bellFinished').replace(
              '{{done}}',
              String(batchJob.metadata.counts.done + batchJob.metadata.counts.done_with_issues),
            ),
          );
        }
        return;
      }
      if (isExportJob(job)) {
        // It stays until the file is downloaded or it is closed: the file is what the person waited for.
        toast.success(t('navigation', 'exportReady'), {
          id: job.id,
          duration: Infinity,
          action: {label: t('navigation', 'exportDownload'), onClick: () => void downloadExport(job)},
        });
        return;
      }
      toast.success(getCompletionMessage(job), {
        duration: 5000,
          action:
              job.type === 'zotero-import'
                  ? {
                      label: t('navigation', 'viewProject'),
                      onClick: () => {
                          const zoteroJob = job as ZoteroImportJob;
                          navigate(`/projects/${zoteroJob.metadata.projectId}?tab=articles`);
                      },
                  }
                  : undefined,
      });
    },
    onJobFailed: (job) => {
      if (job.type === 'ai-batch') {
        const {stopCode, projectId} = (job as AiBatchJob).metadata;
        toast.error(stopCodeMessage(stopCode), {duration: 7000, action: engineProblemAction(stopCode, projectId)});
        return;
      }
      if (isExportJob(job)) {
        toast.error(extractionExportErrorText(undefined, job.error), {duration: 7000});
        return;
      }
        toast.error(`${t('navigation', 'errorPrefix')}: ${job.error || t('navigation', 'operationFailed')}`, {
        duration: 7000,
      });
    },
  });

    // Count unread notifications (finished after the bell was last opened)
  const unreadCount = countUnreadJobs(recentJobs, lastReadAt);

  const hasActiveBackgroundJobs = jobs.some(
    (job) => job.status === 'pending' || job.status === 'running'
  );

  // Opening the bell marks everything read (clears the badge). Not in render —
  // fires from the Radix open-change event.
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) markAllRead();
  };

  const bellLabel = hasActiveBackgroundJobs
    ? t('navigation', 'notificationsAriaBackgroundActive')
    : unreadCount > 0
      ? t('navigation', 'notificationsAriaUnread').replace('{{count}}', String(unreadCount))
      : t('navigation', 'notifications');

  const handleRemoveJob = (jobId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    removeJob(jobId);
  };

  const handleClearAll = () => {
    clearCompletedJobs();
      toast.info(t('navigation', 'notificationsCleared'));
  };

  const handleJobClick = (job: BackgroundJob) => {
    if (job.type === 'ai-batch') {
      setBatchIdForSheet((job as AiBatchJob).metadata.batchId);
      setOpen(false);
      return;
    }
    if (job.type === 'zotero-import' && job.status === 'completed') {
      const zoteroJob = job as ZoteroImportJob;
      navigate(`/projects/${zoteroJob.metadata.projectId}?tab=articles`);
      setOpen(false);
        return;
    }
  };

  return (
    <DropdownMenu open={open} onOpenChange={handleOpenChange}>
      <DropdownMenuTrigger asChild>
        {folded ? (
          <span aria-hidden="true" className="pointer-events-none fixed right-3 top-24 size-px opacity-0" />
        ) : (
        <IconButton
          label={bellLabel}
          side="bottom"
          className={cn(
              'relative',
              hasActiveBackgroundJobs && 'text-foreground/90 [&_svg]:opacity-90'
          )}
          aria-busy={hasActiveBackgroundJobs}
          icon={
            <>
              <Bell strokeWidth={1.5}/>
              {hasActiveBackgroundJobs && (
                  <span
                      className="pointer-events-none absolute bottom-1 right-1 h-1.5 w-1.5 rounded-full bg-info shadow-[0_0_0_1px_hsl(var(--background))] motion-safe:animate-pulse"
                      aria-hidden
                  />
              )}
              {unreadCount > 0 && (
                // Non-destructive: a finished background job is informational, not an
                // error — a primary-accent count, not the alarming red destructive
                // badge. The count is announced via the button's aria-label, so the
                // badge itself is aria-hidden to avoid a double read.
                <Badge
                  variant="default"
                  aria-hidden="true"
                  className="absolute -top-1 -right-1 h-5 w-5 flex items-center justify-center p-0 text-[10px]"
                >
                  {unreadCount > 9 ? '9+' : unreadCount}
                </Badge>
              )}
            </>
          }
        />
        )}
      </DropdownMenuTrigger>
      
      <DropdownMenuContent align="end" className="w-[min(400px,calc(100vw-1rem))]">
        <DropdownMenuLabel className="flex items-center justify-between">
            <span>{t('navigation', 'notifications')}</span>
          {recentJobs.some(j => j.status === 'completed' || j.status === 'failed') && (
            <Button
              variant="ghost"
              size="sm"
              onClick={handleClearAll}
            >
                {t('navigation', 'clear')}
            </Button>
          )}
        </DropdownMenuLabel>
        
        <DropdownMenuSeparator />
        
        <ScrollArea className="max-h-[500px]">
          {recentJobs.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              <Bell className="h-8 w-8 mx-auto mb-2 opacity-50" />
                <p>{t('navigation', 'noNotifications')}</p>
            </div>
          ) : (
            <div className="space-y-1 p-1">
              {recentJobs.map((job) => (
                <NotificationItem
                  key={job.id}
                  job={job}
                  onRemove={handleRemoveJob}
                  onClick={handleJobClick}
                  onDownload={(exportJob) => void downloadExport(exportJob)}
                  onCancelBatch={handleCancelBatch}
                />
              ))}
            </div>
          )}
        </ScrollArea>
      </DropdownMenuContent>
      <BatchDetailsSheet
        batchId={batchIdForSheet}
        onOpenChange={(next) => !next && setBatchIdForSheet(null)}
      />
    </DropdownMenu>
  );
}

// =================== ITEM COMPONENT ===================

interface NotificationItemProps {
  job: BackgroundJob;
  onRemove: (jobId: string, e: React.MouseEvent) => void;
  onClick: (job: BackgroundJob) => void;
  onDownload: (job: ExportJob) => void;
  onCancelBatch: (batchId: string) => void;
}

function NotificationItem({ job, onRemove, onClick, onDownload, onCancelBatch }: NotificationItemProps) {
  const icon = getJobIcon(job);
    const isClickable =
        job.type === 'ai-batch' ||
        (job.status === 'completed' && job.type === 'zotero-import');

  return (
    <div
      className={cn(
        'group relative p-3 rounded-lg border transition-colors',
        isClickable ? 'hover:bg-accent' : 'bg-background'
      )}
    >
      {isClickable && (
        // Stretched control instead of an onClick on the card: the card nests
        // the dismiss button, and interactive elements must not nest. It is a
        // menuitem, not a <button>, because Radix menus swallow Tab
        // (@radix-ui/react-menu preventDefaults it) — arrow keys reach only
        // menuitems, so a <button> here is mouse-only.
        <DropdownMenuItem
          aria-label={getJobTitle(job)}
          onSelect={() => onClick(job)}
          className="absolute inset-0 rounded-lg p-0 focus:bg-transparent data-[highlighted]:bg-transparent focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        />
      )}
      <div className="flex items-start gap-3">
          {/* Icon */}
        <div className="shrink-0 mt-0.5">
          {icon}
        </div>

          {/* Content */}
        <div className="flex-1 min-w-0 space-y-1">
          <div className="flex items-start justify-between gap-2">
            <p className="text-sm font-medium leading-tight">
              {getJobTitle(job)}
            </p>

            <IconButton
              label={t('navigation', 'notificationDismiss')}
              size="icon-xs"
              className="relative z-10 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 [@media(pointer:coarse)]:opacity-100 transition-opacity"
              onClick={(e) => onRemove(job.id, e)}
              icon={<X />}
            />
          </div>

          <p className="text-xs text-muted-foreground line-clamp-2">
            {getJobDescription(job)}
          </p>

          {/* AI batch summary (§11): progress + Cancel while active, finished summary otherwise */}
          {job.type === 'ai-batch' && (
            <AiBatchNotificationBody job={job as AiBatchJob} onCancelBatch={onCancelBatch} />
          )}

          {/* Progress (while running) */}
          {job.type !== 'ai-batch' && job.status === 'running' && job.progress && (
            <div className="space-y-1 pt-1">
              <div className="flex items-center justify-between text-xs">
                <span className="text-muted-foreground truncate flex-1">
                  {job.progress.message}
                </span>
                <span className="text-muted-foreground ml-2 shrink-0">
                  {job.progress.total > 0 ? `${job.progress.current}/${job.progress.total}` : '—'}
                </span>
              </div>
              <Progress
                  value={job.progress.total > 0 ? (job.progress.current / job.progress.total) * 100 : 0}
                className="h-1"
              />
            </div>
          )}

          {/* Stats (when completed) */}
          {job.type !== 'ai-batch' && job.status === 'completed' && job.stats && (
            <div className="flex items-center gap-3 text-xs text-muted-foreground pt-1">
              {job.stats.imported !== undefined && job.stats.imported > 0 && (
                <span>{job.stats.imported} {t('navigation', 'importedCount')}</span>
              )}
              {job.stats.updated !== undefined && job.stats.updated > 0 && (
                <span>{job.stats.updated} {t('navigation', 'updatedCount')}</span>
              )}
              {job.stats.pdfsDownloaded !== undefined && job.stats.pdfsDownloaded > 0 && (
                <span>{job.stats.pdfsDownloaded} {t('navigation', 'pdfsLabel')}</span>
              )}
            </div>
          )}

          {isExportJob(job) && job.status === 'completed' && (
            // A menuitem for the same reason as the stretched one above.
            <DropdownMenuItem
              aria-label={t('navigation', 'exportDownloadNamed').replace('{{name}}', getJobTitle(job))}
              onSelect={() => onDownload(job)}
              className={cn(buttonVariants({variant: 'outline', size: 'sm'}), 'mt-1 w-fit')}
            >
              <Download aria-hidden />
              {t('navigation', 'exportDownload')}
            </DropdownMenuItem>
          )}

          {/* Timestamp */}
          <p className="text-xs text-muted-foreground">
            {getJobTimestamp(job)}
          </p>
        </div>
      </div>
    </div>
  );
}

// =================== AI BATCH SUMMARY ===================

interface AiBatchNotificationBodyProps {
  job: AiBatchJob;
  onCancelBatch: (batchId: string) => void;
}

function AiBatchNotificationBody({job, onCancelBatch}: AiBatchNotificationBodyProps) {
  const origin = agentOriginLabel(job.metadata.startedByAgent, job.metadata.agentTokenName);
  return (
    <>
      {origin && (
        <p className="min-w-0 truncate text-xs text-muted-foreground" title={origin}>
          {origin}
        </p>
      )}
      <AiBatchStatus job={job} onCancelBatch={onCancelBatch} />
    </>
  );
}

function AiBatchStatus({job, onCancelBatch}: AiBatchNotificationBodyProps) {
  const {counts, state, stalled, stopCode, batchId} = job.metadata;
  const done = counts.done + counts.done_with_issues;

  if (state === 'active') {
    return (
      <div className="space-y-1 pt-1">
        <div className="flex items-center justify-between text-xs">
          <span className="text-muted-foreground truncate flex-1">
            {t('aiBatch', 'bellProgress').replace('{{done}}', String(done)).replace('{{total}}', String(counts.total))}
          </span>
          <Button
            variant="ghost"
            size="sm"
            className="relative z-10"
            onClick={(e) => {
              e.stopPropagation();
              onCancelBatch(batchId);
            }}
          >
            {t('aiBatch', 'bellCancel')}
          </Button>
        </div>
        <Progress value={counts.total > 0 ? (done / counts.total) * 100 : 0} className="h-1" />
      </div>
    );
  }

  return (
    <div className="space-y-0.5 pt-1 text-xs text-muted-foreground">
      <p>{t('aiBatch', 'bellFinished').replace('{{done}}', String(done))}</p>
      {counts.needs_attention > 0 && (
        <p>
          {counts.needs_attention === 1
            ? t('aiBatch', 'bellNeedsAttentionOne')
            : t('aiBatch', 'bellNeedsAttention').replace('{{n}}', String(counts.needs_attention))}
        </p>
      )}
      {stopCode && <p>{stopCodeMessage(stopCode)}</p>}
      {state === 'cancelled' && (
        <p>
          {t('aiBatch', 'bellCancelled')
            .replace('{{done}}', String(done))
            .replace('{{notRun}}', String(counts.not_run))}
        </p>
      )}
      {stalled && <p>{t('aiBatch', 'bellStalled')}</p>}
    </div>
  );
}

// =================== HELPERS ===================

function isExportJob(job: BackgroundJob): job is ExportJob {
  return job.type === 'articles-export' || job.type === 'extraction-export';
}

function getJobIcon(job: BackgroundJob) {
  switch (job.status) {
    case 'running':
    case 'pending':
      return <Loader2 className="h-4 w-4 animate-spin text-info" />;
    case 'completed':
      return <CheckCircle2 className="h-4 w-4 text-success" />;
    case 'failed':
      return <XCircle className="h-4 w-4 text-destructive" />;
    case 'cancelled':
      return <XCircle className="h-4 w-4 text-warning" />;
    default:
      return <Clock className="h-4 w-4 text-muted-foreground" />;
  }
}

function getJobTitle(job: BackgroundJob): string {
  if (job.type === 'ai-batch') {
    const metadata = (job as AiBatchJob).metadata;
    const key = metadata.kind === 'quality_assessment' ? 'bellTitleAssessment' : 'bellTitleExtraction';
    return t('aiBatch', key).replace('{{template}}', metadata.templateName);
  }
  if (job.type === 'zotero-import') {
      return t('navigation', 'zoteroImport');
  }
    if (job.type === 'articles-export') {
        return t('articles', 'exportTitle');
    }
    if (job.type === 'extraction-export') {
        return t('extraction', 'exportDialogTitle');
    }
    return t('navigation', 'backgroundTask');
}

function getJobDescription(job: BackgroundJob): string {
  if (job.type === 'ai-batch') {
    return (job as AiBatchJob).metadata.projectName;
  }
  if (job.type === 'zotero-import') {
    const metadata = (job as ZoteroImportJob).metadata;
    const collectionName = metadata.collectionName || t('navigation', 'defaultCollectionName');
      const projectName = metadata.projectName || t('navigation', 'defaultProjectName');

    if (job.status === 'running' || job.status === 'pending') {
        return `${t('navigation', 'importingTo')} "${collectionName}" → "${projectName}"`;
    } else if (job.status === 'completed') {
        return `"${collectionName}" ${t('navigation', 'importedSuccess')}`;
    } else if (job.status === 'failed') {
        return job.error || t('navigation', 'importError');
    }
  }
    if (job.type === 'articles-export') {
        const metadata = (job as ArticlesExportJob).metadata;
        const formats = metadata.formats.join(', ').toUpperCase();
        if (job.status === 'running' || job.status === 'pending') {
            return `${t('articles', 'exportInProgress')} (${tn('scope', metadata.articleCount, 'articleCountOne', 'articleCount')}, ${formats})`;
        }
        if (job.status === 'completed') {
            const skipped = job.stats?.skipped ?? 0;
            return skipped > 0
                ? tn('articles', skipped, 'exportSkippedFilesCountOne', 'exportSkippedFilesCount')
                : t('navigation', 'exportReady');
        }
        if (job.status === 'failed') {
            return job.error || t('articles', 'exportFailed');
        }
        if (job.status === 'cancelled') {
            return t('articles', 'exportCancelled');
        }
    }
    if (job.type === 'extraction-export') {
        const metadata = (job as ExtractionExportJob).metadata;
        const templateName = metadata.templateName || t('navigation', 'defaultTemplateName');
        if (job.status === 'running' || job.status === 'pending') {
            return `${t('extraction', 'exportGenerating')} (${tn('scope', metadata.articleCount, 'articleCountOne', 'articleCount')}, ${templateName})`;
        }
        if (job.status === 'completed') {
            return t('navigation', 'exportReady');
        }
        if (job.status === 'failed') {
            return extractionExportErrorText(undefined, job.error);
        }
        if (job.status === 'cancelled') {
            return t('articles', 'exportCancelled');
        }
    }

    return job.status === 'completed' ? t('navigation', 'statusCompleted') : job.error || t('navigation', 'statusInProgress');
}

function getCompletionMessage(job: BackgroundJob): string {
  if (job.type === 'zotero-import') {
    const stats = job.stats || {};
    const parts: string[] = [];

      if (stats.imported) parts.push(`${stats.imported} ${t('navigation', 'importedCount')}`);
      if (stats.updated) parts.push(`${stats.updated} ${t('navigation', 'updatedCount')}`);
      if (stats.removedAtSource) parts.push(`${stats.removedAtSource} ${t('navigation', 'removedCount')}`);
      if (stats.reactivated) parts.push(`${stats.reactivated} ${t('navigation', 'reactivatedCount')}`);
    if (stats.pdfsDownloaded) parts.push(`${stats.pdfsDownloaded} ${t('navigation', 'pdfsLabel')}`);

      return `${t('navigation', 'importComplete')} ${parts.join(', ')}`;
  }
    return t('navigation', 'taskCompleteSuccess');
}

function getJobTimestamp(job: BackgroundJob): string {
  const timestamp = job.completedAt || job.startedAt || job.createdAt;
  const now = Date.now();
  const diff = now - timestamp;

  const seconds = Math.floor(diff / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  const days = Math.floor(hours / 24);

    if (days > 0) return `${days}d ${t('navigation', 'timeAgo')}`;
    if (hours > 0) return `${hours}h ${t('navigation', 'timeAgo')}`;
    if (minutes > 0) return `${minutes}min ${t('navigation', 'timeAgo')}`;
    if (seconds > 5) return `${seconds}s ${t('navigation', 'timeAgo')}`;
    return t('navigation', 'timeNow');
}

