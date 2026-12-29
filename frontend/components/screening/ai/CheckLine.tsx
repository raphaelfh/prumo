/**
 * How far the open random check is, in one line, with the one step it has: the record the person passed, or for
 * a manager the end. On the page, and short in the answer bar. Nothing while none is open.
 */
import {Button} from '@/components/ui/button';
import {useAiCheck, useWriteAiCheck} from '@/hooks/screening/useAiCheck';
import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useStepAfterAnswer} from '@/hooks/screening/useStepAfterAnswer';
import {t} from '@/lib/copy';
import {checkErrorMessage, checkLine, isEndedElsewhere, saidAfterAnswer} from '@/lib/screening/aiOnly';
import {isCheckOpen} from '@/lib/screening/home';
import {cn} from '@/lib/utils';
import type {ScreeningConfigRead} from '@/services/screeningService';

interface CheckLineProps {
  projectId: string;
  config: ScreeningConfigRead;
  /** In the answer bar: the next record is on the screen, so no way to a passed one. */
  isShort?: boolean;
}

export function CheckLine({projectId, config, isShort = false}: CheckLineProps) {
  const go = useScreeningGo();
  const leadTo = useStepAfterAnswer();
  const checking = isCheckOpen(config);
  const {data: check, isMissing, refetch} = useAiCheck(projectId, config, checking);
  const rows = useScreeningRecords(projectId, 'title_abstract', checking).data?.rows;
  const write = useWriteAiCheck(projectId);
  if (!checking) return null;
  if (!check) {
    if (!isMissing || isShort) return null;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p>{t('screeningCheck', 'orderFailed')}</p>
        <Button type="button" variant="outline" size="xs" className="text-foreground" onClick={() => void refetch()}>
          {t('screeningHome', 'retry')}
        </Button>
      </div>
    );
  }

  const {text, step} = checkLine(check, config.can_manage);
  const passed = check.waiting_for_me ?? [];
  const first = rows?.find((row) => row.assignment_id === passed[0]);
  // The result is a page of its own, which says also that there is none: this line goes with the check.
  const toResult = () => leadTo('ai_check');
  const end = () =>
    write.mutate(
      {action: 'finish', checkId: check.check_id ?? undefined},
      {onSuccess: toResult, onError: (error) => isEndedElsewhere(error) && toResult()},
    );
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <p className={cn('tabular-nums', isShort && 'text-muted-foreground')}>
        {isShort ? saidAfterAnswer(check, config.can_manage) : text}
      </p>
      {step === 'gap' && first && !isShort && (
        <Button type="button" variant="outline" size="xs" className="text-foreground" onClick={() => go('title_abstract', {article: first.article_id})}>
          {t('screeningCheck', passed.length === 1 ? 'openOne' : 'openFirst')}
        </Button>
      )}
      {(step === 'result' || step === 'close') && (
        <Button type="button" variant="outline" size="xs" className="text-foreground" aria-disabled={write.isBusy} onClick={end}>
          {t('screeningCheck', step === 'result' ? 'seeResult' : 'close')}
        </Button>
      )}
      {write.isError && (
        <p role="alert" className="text-destructive">
          {checkErrorMessage(write.error)}
        </p>
      )}
    </div>
  );
}
