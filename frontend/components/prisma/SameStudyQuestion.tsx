/**
 * "Do any of the included reports describe the same study?" PRISMA counts studies and reports
 * apart, and only a person knows which reports belong together, so the figure has no number of
 * studies until a manager answers. Asked above the figure and in the Counts, and again once the
 * included reports are others than the ones answered for. `isAsked` says when.
 */
import {useId} from 'react';
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {useSetReconciliation} from '@/hooks/screening/useStudies';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {PrismaCountsRead} from '@/services/screeningService';

export type StudyCounts = Pick<
  PrismaCountsRead,
  | 'studies_included'
  | 'studies_reconciled_at'
  | 'studies_reconciled_reports'
  | 'studies_current_reports'
  | 'reports_assessed'
  | 'reports_included'
  | 'full_text_in_progress'
  | 'ta_included'
>;

/** How the included reports moved since the answer; null when they did not, or nobody answered. */
function movedNote({studies_reconciled_reports: then, studies_current_reports: now}: StudyCounts): string | null {
  if (then === null || now === null || then === now) return null;
  const n = Math.abs(now - then);
  const key = now > then ? (n === 1 ? 'movedMoreOne' : 'movedMoreMany') : n === 1 ? 'movedLessOne' : 'movedLessMany';
  return fill(t('studies', key), {n});
}

/** The included reports to ask about; 0 while full text runs, when their number is not final. */
function askable(counts: StudyCounts): number {
  if (counts.reports_assessed === null) return counts.ta_included;
  return counts.full_text_in_progress ? 0 : (counts.reports_included ?? 0);
}

/** Whether a manager has a question to answer: nobody did, or the included reports moved since. */
export function isAsked(counts: StudyCounts): boolean {
  return askable(counts) > 0 && (counts.studies_included === null || movedNote(counts) !== null);
}

export function SameStudyQuestion({projectId, counts}: {projectId: string; counts: StudyCounts}) {
  const headingId = useId();
  const {isManager} = useProjectMemberRole(projectId);
  const save = useSetReconciliation(projectId);
  const n = askable(counts);
  const moved = movedNote(counts);

  return (
    <section
      aria-labelledby={headingId}
      className="flex w-full flex-col gap-2 rounded-lg border border-border/40 bg-muted/40 p-3 text-left"
    >
      <h3 id={headingId} className="text-sm font-semibold text-foreground">
        {n > 1 ? fill(t('studies', 'question'), {n}) : t('studies', 'questionOne')}
      </h3>
      {moved && <p className="text-[13px] text-foreground">{moved}</p>}
      <p className="text-[13px] text-muted-foreground">{t('studies', 'questionWhy')}</p>
      {isManager ? (
        <>
          <p className="text-[13px] text-muted-foreground">{t('studies', 'questionHow')}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={save.isPending} onClick={() => save.mutate(true)}>
              {t('studies', save.isPending ? 'saving' : 'answerNo')}
            </Button>
            <Button asChild variant="outline">
              <Link to={`/projects/${projectId}?tab=articles`}>{t('studies', 'answerYes')}</Link>
            </Button>
          </div>
        </>
      ) : (
        <p className="text-[13px] text-foreground">{t('studies', 'questionManagers')}</p>
      )}
      {save.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          {t('studies', 'errorReconcile')}
        </p>
      )}
    </section>
  );
}
