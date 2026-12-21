/**
 * The manager's AI pre-screen panel: what the latest run did (its four outcomes in
 * `BatchDetailsSheet`'s vocabulary), progress and Cancel while it runs, and Start behind a confirm
 * that states how many enrolled records it may cover. The server is the authority: it refuses a
 * start with its own 409 (running, no protocol, nothing to run, over the cap), worded here.
 */
import {useState} from 'react';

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
import {Progress} from '@/components/ui/progress';
import {useCancelAiRun, useStartAiPrescreen} from '@/hooks/screening/useScreeningAi';
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import {aiRunErrorMessage} from '@/lib/screening/errors';
import type {ScreeningAiRunRead} from '@/services/screeningService';

function RunCounts({run}: {run: ScreeningAiRunRead}) {
  const {ok, failed, no_abstract, unprocessed} = run.counts;
  const rows = [
    [t('aiBatch', 'sheetGroupDone'), ok],
    [t('aiBatch', 'sheetGroupNeedsAttention'), failed],
    [t('aiBatch', 'sheetGroupSkipped'), no_abstract],
    [t('aiBatch', 'sheetGroupNotRun'), unprocessed],
  ] as const;
  return (
    <div className="flex flex-col gap-1.5">
      <table aria-label={t('screeningAi', 'runCountsLabel')} className="w-full max-w-sm text-[13px]">
        <tbody>
          {rows.map(([label, count]) => (
            <tr key={label} className="border-b border-border/40">
              <th scope="row" className="py-1 text-left font-normal text-muted-foreground">
                {label}
              </th>
              <td className="py-1 text-right tabular-nums text-foreground">{count}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-xs text-muted-foreground">{t('screeningAi', 'runLegend')}</p>
    </div>
  );
}

function RunProgress({run}: {run: ScreeningAiRunRead}) {
  const {total, unprocessed} = run.counts;
  const done = total - unprocessed;
  const percent = total > 0 ? Math.round((done / total) * 100) : 0;
  return (
    <div className="flex flex-col gap-1">
      <Progress value={percent} aria-valuenow={percent} aria-label={t('screeningAi', 'runProgressLabel')} className="h-1.5" />
      <p className="text-xs text-muted-foreground">
        {t('screeningAi', total === 1 ? 'runProgressOne' : 'runProgress')
          .replace('{{done}}', String(done))
          .replace('{{total}}', String(total))
          .replace('{{n}}', String(total))}
      </p>
    </div>
  );
}

export function AiRunPanel({
  projectId,
  run,
  enrolled,
}: {
  projectId: string;
  run: ScreeningAiRunRead | null;
  /** Enrolled title/abstract records: the most a start can cover (records with a suggestion are skipped). */
  enrolled: number;
}) {
  const start = useStartAiPrescreen(projectId);
  const cancel = useCancelAiRun(projectId);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const active = run?.active ?? false;
  const error = start.error ?? cancel.error;

  return (
    <section className="flex flex-col gap-3">
      <h2 className="text-sm font-semibold text-foreground">{t('screeningAi', 'calibrationTitle')}</h2>
      {run ? (
        <>
          <p className="flex flex-wrap gap-x-1 text-xs text-muted-foreground">
            <span>
            {t('screeningAi', 'runEngine')
              .replace('{{model}}', run.engine.model)
              .replace('{{provider}}', run.engine.provider)
              .replace('{{name}}', run.prompt.name)
              .replace('{{version}}', run.prompt.version)
              .replace('{{revision}}', String(run.prompt.protocol_revision))}
            </span>
            <span>{t('screeningAi', 'runStarted').replace('{{when}}', formatCalendarDate(run.created_at))}</span>
            {run.cancelled_at && <span>{t('screeningAi', 'runCancelled')}</span>}
          </p>
          <RunCounts run={run} />
          {active && <RunProgress run={run} />}
        </>
      ) : (
        <p className="text-[13px] text-muted-foreground">{t('screeningAi', 'runNone')}</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" disabled={active || start.isPending} onClick={() => setConfirmOpen(true)}>
          {start.isPending ? t('screeningAi', 'runStarting') : t('screeningAi', 'runStart')}
        </Button>
        {active && (
          <Button size="sm" variant="outline" disabled={cancel.isPending} onClick={() => {
              start.reset();
              cancel.mutate();
            }}>
            {cancel.isPending ? t('screeningAi', 'runCancelling') : t('screeningAi', 'runCancel')}
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-[13px] text-destructive">
          {aiRunErrorMessage(error)}
        </p>
      )}
      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('screeningAi', 'runConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('screeningAi', enrolled === 1 ? 'runConfirmBodyOne' : 'runConfirmBody').replace(
                '{{n}}',
                String(enrolled),
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('screeningAi', 'dialogCancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => {
                cancel.reset();
                start.mutate();
              }}>{t('screeningAi', 'runConfirmAction')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
