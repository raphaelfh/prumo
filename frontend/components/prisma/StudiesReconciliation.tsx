/**
 * The unique-studies line of the PRISMA tab. `studies_included` is null until a manager
 * verifies that every grouping of related reports is recorded; then it counts distinct
 * studies among the included reports. Zero is a number, never "Not verified". When the
 * number of included reports moved after the verification, a note says by how many and the
 * manager can verify again.
 */
import {useId, useState} from 'react';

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
import {useSetReconciliation} from '@/hooks/screening/useStudies';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import type {PrismaCountsRead} from '@/services/screeningService';

type Counts = Pick<
  PrismaCountsRead,
  | 'studies_included'
  | 'studies_reconciled_at'
  | 'studies_reconciled_reports'
  | 'studies_current_reports'
  | 'externally_selected'
>;

/** "N reports included since verification" (or fewer), singular for one; null when nothing moved. */
function staleNote(counts: Counts): string | null {
  const {studies_reconciled_reports: then, studies_current_reports: now} = counts;
  if (then === null || now === null || then === now) return null;
  const more = now > then;
  const n = Math.abs(now - then);
  const key = more ? (n === 1 ? 'staleMoreOne' : 'staleMoreMany') : n === 1 ? 'staleLessOne' : 'staleLessMany';
  return t('studies', key).replace('{{n}}', String(n));
}

export function StudiesReconciliation({projectId, counts}: {projectId: string; counts: Counts}) {
  const headingId = useId();
  const {isManager} = useProjectMemberRole(projectId);
  const save = useSetReconciliation(projectId);
  const [withdrawing, setWithdrawing] = useState(false);
  const verified = counts.studies_included !== null && counts.studies_reconciled_at !== null;
  const stale = verified ? staleNote(counts) : null;

  return (
    <section aria-labelledby={headingId} className="flex w-full max-w-xl flex-col gap-2 text-left">
      <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
        {t('studies', 'uniqueStudies')}
      </h3>
      <table className="w-full text-[13px]">
        <tbody>
          <tr className="h-9 border-b border-border/30">
            <th scope="row" className="py-1.5 text-left font-normal text-foreground">
              {t('studies', 'uniqueStudies')}
            </th>
            <td className="py-1.5 text-right font-medium tabular-nums text-foreground">
              {verified ? counts.studies_included : t('studies', 'notVerified')}
            </td>
          </tr>
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">
        {verified
          ? t('studies', 'verifiedOn').replace('{{date}}', formatCalendarDate(counts.studies_reconciled_at as string))
          : t('studies', 'notVerifiedHint')}
      </p>
      {counts.externally_selected > 0 && (
        <p className="text-xs text-muted-foreground">{t('studies', 'includedOnlyHint')}</p>
      )}
      {stale && <p className="text-[13px] text-foreground">{stale}</p>}
      {isManager && (
        <div className="flex flex-wrap gap-2">
          {(!verified || stale) && (
            <Button type="button" variant="outline" disabled={save.isPending} onClick={() => save.mutate(true)}>
              {save.isPending ? t('studies', 'saving') : t('studies', verified ? 'reverify' : 'verify')}
            </Button>
          )}
          {verified && (
            <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => setWithdrawing(true)}>
              {t('studies', 'withdraw')}
            </Button>
          )}
        </div>
      )}
      {save.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          {t('studies', 'errorReconcile')}
        </p>
      )}
      {withdrawing && (
        <AlertDialog open onOpenChange={(open) => !open && setWithdrawing(false)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t('studies', 'withdrawTitle')}</AlertDialogTitle>
              <AlertDialogDescription>{t('studies', 'withdrawBody')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{t('studies', 'cancel')}</AlertDialogCancel>
              <AlertDialogAction onClick={() => save.mutate(false)}>{t('studies', 'withdrawConfirm')}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </section>
  );
}
