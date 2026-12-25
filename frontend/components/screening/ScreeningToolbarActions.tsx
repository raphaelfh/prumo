/**
 * The workspace toolbar's actions: the PubMed import (every member except a
 * viewer), enrolment and "Send to full text" (manager), "Export excluded
 * reports" (every member, full text), the "Missing PDFs (n)" shortcut (full
 * text) and "Start screening" (a reviewer with
 * records left). Which ones render is the workspace's call.
 */
import {useQueryClient} from '@tanstack/react-query';
import {useId, useState} from 'react';
import {Link, useSearchParams} from 'react-router';
import {toast} from 'sonner';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {Button} from '@/components/ui/button';
import {duplicatesQueryOptions} from '@/hooks/screening/useDuplicates';
import {useArticleScopeQuery} from '@/hooks/shared/useArticleScopeQuery';
import {useEnrollArticles} from '@/hooks/screening/useScreeningConfig';
import {t} from '@/lib/copy';
import type {screening} from '@/lib/copy/screening';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {excludedReportsCsv} from '@/lib/screening/records';
import type {ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';

import {downloadCsv} from './ScreeningRecordTable';

interface EnrollAllButtonProps {
  projectId: string;
  label: string;
  disabled?: boolean;
  size?: 'sm' | 'default';
  variant?: 'default' | 'outline';
  className?: string;
}

/**
 * Enrolls every not-yet-enrolled project article (empty body) and toasts the
 * outcome. Open duplicate pairs get one "Enroll anyway?" prompt first; the
 * check is advisory, so a failed duplicates read enrolls directly.
 */
export function EnrollAllButton({projectId, label, disabled = false, size, variant, className}: EnrollAllButtonProps) {
  const enroll = useEnrollArticles(projectId);
  const queryClient = useQueryClient();
  const [, setSearchParams] = useSearchParams();
  const [openPairs, setOpenPairs] = useState<number | null>(null);
  const [checking, setChecking] = useState(false);

  const runEnroll = () =>
    enroll.mutate(
      {},
      {
        onSuccess: (result) =>
          toast.success(t('screening', 'enrolledToast').replace('{{n}}', String(result.enrolled))),
        onError: (error) => toast.error(screeningErrorMessage(error)),
      },
    );

  const onClick = () => {
    setChecking(true);
    queryClient
      .fetchQuery({...duplicatesQueryOptions(projectId), staleTime: 0})
      .then(
        (read) => read.open.length,
        () => 0,
      )
      .then((open) => {
        setChecking(false);
        if (open > 0) setOpenPairs(open);
        else runEnroll();
      });
  };

  const reviewDuplicates = () => {
    setOpenPairs(null);
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('screeningTab', 'duplicates');
        return next;
      },
      {replace: true},
    );
  };

  return (
    <>
      <Button
        size={size}
        variant={variant}
        className={className}
        onClick={onClick}
        disabled={disabled || checking || enroll.isPending}
      >
        {label}
      </Button>
      <AlertDialog open={openPairs !== null} onOpenChange={(open) => !open && setOpenPairs(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('duplicates', 'enrollAnywayTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {openPairs === 1
                ? t('duplicates', 'enrollAnywayBodyOne')
                : t('duplicates', 'enrollAnywayBody').replace('{{n}}', String(openPairs ?? 0))}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={reviewDuplicates}>{t('duplicates', 'reviewDuplicates')}</AlertDialogCancel>
            <AlertDialogAction onClick={runEnroll}>{t('duplicates', 'enrollAnywayConfirm')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

interface PubMedImportButtonProps {
  /** Opens the PubMed dialog (owned by ProjectView). Takes the button: Safari does not focus it on a click. */
  onOpen: (opener: HTMLElement) => void;
  className?: string;
}

/** Any project member may import (import role is membership); the dialog owns the rest. */
export function PubMedImportButton({onOpen, className}: PubMedImportButtonProps) {
  return (
    <Button variant="outline" size="sm" className={className} onClick={(event) => onOpen(event.currentTarget)}>
      {t('screening', 'importOpen')}
    </Button>
  );
}

/** Screening's way into the work: Extraction on the included reports, shown only when there are some. */
export function OpenIncludedReportsLink({projectId}: {projectId: string}) {
  const included = useArticleScopeQuery(projectId, 'included');
  if (!included.data || included.data.screening === 'unconfigured' || included.data.count === 0) return null;
  return (
    <Button asChild variant="outline" size="sm" className="shrink-0">
      <Link to={`/projects/${projectId}?tab=extraction&scope=included`}>{t('scope', 'openIncluded')}</Link>
    </Button>
  );
}

/** Opens the first To screen record in queue order, panel maximized. */
export function StartScreeningButton({disabled = false, onStart}: {disabled?: boolean; onStart: () => void}) {
  return (
    <Button size="sm" className="shrink-0" onClick={onStart} disabled={disabled}>
      {t('screening', 'startScreening')}
    </Button>
  );
}

/** Why "Send to full text" cannot run, or null when it can. */
function sendBlocker(config: ScreeningConfigRead): keyof typeof screening | null {
  if (config.full_text_reviewer_count === null) return 'sendDisabledOff';
  if (config.exclusion_reasons.length === 0) return 'sendDisabledReasons';
  if (config.full_text_ready === 0) return 'sendDisabledNone';
  return null;
}

const BLOCKER_LINK: Partial<Record<keyof typeof screening, {search: string; label: keyof typeof screening}>> = {
  sendDisabledOff: {search: '?tab=screening&screeningTab=settings', label: 'sendBlockerOpenSettings'},
  sendDisabledReasons: {search: '?tab=protocol&section=eligibility', label: 'sendBlockerOpenEligibility'},
};

/** Why "Send to full text" cannot run, as visible text; a manager also gets the one link that fixes it. */
export function SendBlockerNote({config, id}: {config: ScreeningConfigRead; id?: string}) {
  const blocker = sendBlocker(config);
  if (blocker === null) return null;
  const link = config.can_manage ? BLOCKER_LINK[blocker] : undefined;
  return (
    <span id={id} className="text-[12px] text-muted-foreground">
      {t('screening', blocker)}
      {link && (
        <>
          {' '}
          <Link to={{search: link.search}} className="underline-offset-4 hover:text-foreground hover:underline">
            {t('screening', link.label)}
          </Link>
        </>
      )}
    </span>
  );
}

/**
 * Enrolls every title/abstract include and maybe at full text (`{phase}`, no
 * ids). The toast counts what this call enrolled: a concurrent send may have
 * taken the rest. The hook refetches the config either way.
 */
export function SendToFullTextButton({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const enroll = useEnrollArticles(projectId);
  const blocker = sendBlocker(config);
  const hintId = useId();
  const onClick = () =>
    enroll.mutate(
      {phase: 'full_text'},
      {
        onSuccess: (result) => toast(t('screening', 'sentToFullText').replace('{{n}}', String(result.enrolled))),
        onError: (error) => toast.error(screeningErrorMessage(error)),
      },
    );
  const button = (
    <Button
      size="sm"
      className="shrink-0"
      onClick={onClick}
      disabled={blocker !== null || enroll.isPending}
      aria-busy={enroll.isPending || undefined}
      aria-describedby={blocker ? hintId : undefined}
    >
      {t('screening', 'sendToFullText').replace('{{n}}', String(config.full_text_ready))}
    </Button>
  );
  if (blocker === null) return button;
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      {button}
      <SendBlockerNote config={config} id={hintId} />
    </span>
  );
}

/** Every excluded full-text report with its reason, whatever the view, search or selection. */
export function ExportExcludedReportsButton({rows}: {rows: ScreeningRecordRow[]}) {
  return (
    <Button
      variant="outline"
      size="sm"
      className="shrink-0"
      onClick={() => downloadCsv(excludedReportsCsv(rows), 'excluded-reports.csv')}
    >
      {t('screening', 'exportExcludedReports')}
    </Button>
  );
}

/** Filters the full-text list to the reports without a PDF; the count is over every row. */
export function MissingPdfsShortcut({count, active, onToggle}: {count: number; active: boolean; onToggle: () => void}) {
  return (
    <Button
      variant={active ? 'secondary' : 'outline'}
      size="sm"
      className="shrink-0"
      aria-pressed={active}
      onClick={onToggle}
    >
      {t('screening', 'missingPdfsShortcut').replace('{{n}}', String(count))}
    </Button>
  );
}
