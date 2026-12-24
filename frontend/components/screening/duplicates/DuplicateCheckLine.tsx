/**
 * One line for the project's duplicate check: how many records are being
 * checked, or that it did not finish, with Retry. Nothing once it is done.
 */
import {toast} from 'sonner';

import {Button} from '@/components/ui/button';
import type {DuplicateCheckRequest} from '@/hooks/screening/useDuplicates';
import {t} from '@/lib/copy';
import {checkDue, checkOnItsWay} from '@/lib/duplicates/check';
import {duplicatesErrorMessage} from '@/lib/duplicates/errors';
import type {DuplicateCheckRead} from '@/services/duplicatesService';

export function DuplicateCheckLine({check, request}: {check: DuplicateCheckRead; request: DuplicateCheckRequest}) {
  if (checkOnItsWay(check) || request.requesting) {
    return (
      <p role="status" className="text-[13px] text-muted-foreground">
        {check.records === 1
          ? t('duplicates', 'checkingOne')
          : t('duplicates', 'checking').replace('{{n}}', check.records.toLocaleString('en-US'))}
      </p>
    );
  }
  // A refused request leaves the check due; one that ran since makes the refusal old news.
  if (check.status !== 'failed' && !(request.requestFailed && checkDue(check))) return null;
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 text-[13px] text-foreground">
      <span>{t('duplicates', 'checkFailed')}</span>
      <Button
        size="sm"
        variant="outline"
        onClick={() => request.request({onError: (error) => toast.error(duplicatesErrorMessage(error))})}
      >
        {t('duplicates', 'checkRetry')}
      </Button>
    </div>
  );
}
