/**
 * One line for the project's duplicate check: how many records are being
 * checked, that it did not finish or cannot be read, with Retry. Nothing once it is
 * done, or with no records to check. `DuplicateAnnouncer` says the same news, so the line
 * is no live region.
 */
import {toast} from 'sonner';

import {Button} from '@/components/ui/button';
import type {DuplicateCheckRequest} from '@/hooks/screening/useDuplicates';
import {t} from '@/lib/copy';
import {checkDue, checkOnItsWay} from '@/lib/duplicates/check';
import {duplicatesErrorMessage} from '@/lib/duplicates/errors';
import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';

export function DuplicateCheckLine({check, request}: {check: DuplicateCheckRead | undefined; request: DuplicateCheckRequest}) {
  if (request.stopped) return <Problem text={t('duplicates', 'checkUnreachable')} onRetry={request.retry} />;
  if (!check || check.records === 0) return null;
  if (checkOnItsWay(check) || request.requesting) {
    return (
      <p data-news="" className="text-[13px] text-muted-foreground">
        {check.records === 1
          ? t('duplicates', 'checkingOne')
          : t('duplicates', 'checking').replace('{{n}}', check.records.toLocaleString('en-US'))}
      </p>
    );
  }
  // A refused request leaves the check due; one that ran since makes the refusal old news.
  if (check.status !== 'failed' && !(request.requestFailed && checkDue(check))) return null;
  return (
    <Problem
      text={t('duplicates', 'checkFailed')}
      onRetry={() => request.request({onError: (error) => toast.error(duplicatesErrorMessage(error))})}
    />
  );
}

function Problem({text, onRetry}: {text: string; onRetry: () => void}) {
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px] text-foreground">
      <span>{text}</span>
      <Button size="sm" variant="outline" onClick={onRetry}>
        {t('duplicates', 'checkRetry')}
      </Button>
    </div>
  );
}
