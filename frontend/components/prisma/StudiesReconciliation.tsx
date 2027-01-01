/**
 * The unique-studies line of the PRISMA tab. `studies_included` is null until a manager answers
 * whether two reports describe one study; then it counts distinct studies among the included
 * reports. Zero is a number, never "Not counted yet".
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
import {isAsked, SameStudyQuestion, type StudyCounts} from '@/components/prisma/SameStudyQuestion';
import {Button} from '@/components/ui/button';
import {useSetReconciliation} from '@/hooks/screening/useStudies';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import type {PrismaCountsRead} from '@/services/screeningService';

type Counts = StudyCounts & Pick<PrismaCountsRead, 'externally_selected'>;

export function StudiesReconciliation({projectId, counts}: {projectId: string; counts: Counts}) {
  const headingId = useId();
  const {isManager} = useProjectMemberRole(projectId);
  const save = useSetReconciliation(projectId);
  const [withdrawing, setWithdrawing] = useState(false);
  const answered = counts.studies_included !== null && counts.studies_reconciled_at !== null;
  const asked = isAsked(counts);

  return (
    <section aria-labelledby={headingId} className="flex w-full max-w-xl flex-col gap-2 text-left">
      <h3 id={headingId} className="text-sm font-semibold text-foreground">
        {t('studies', 'uniqueStudies')}
      </h3>
      <table className="w-full text-[13px]">
        <tbody>
          <tr className="h-9 border-b border-border/30">
            <th scope="row" className="py-1.5 text-left font-normal text-foreground">
              {t('studies', 'uniqueStudies')}
            </th>
            <td className="py-1.5 text-right font-medium tabular-nums text-foreground">
              {answered ? counts.studies_included : t('studies', 'notCounted')}
            </td>
          </tr>
        </tbody>
      </table>
      {(answered || !asked) && (
        <p className="text-xs text-muted-foreground">
          {answered
            ? t('studies', 'answeredOn').replace('{{date}}', formatCalendarDate(counts.studies_reconciled_at as string))
            : t('studies', 'notCountedHint')}
        </p>
      )}
      {counts.externally_selected > 0 && (
        <p className="text-xs text-muted-foreground">{t('studies', 'includedOnlyHint')}</p>
      )}
      {asked && <SameStudyQuestion projectId={projectId} counts={counts} />}
      {isManager && answered && (
        <div>
          <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => setWithdrawing(true)}>
            {t('studies', 'withdraw')}
          </Button>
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
