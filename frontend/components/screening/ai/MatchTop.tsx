/**
 * The first lines of Criteria about the AI match of the open record: that it comes after the answer, with
 * Show now and its warning; that the answer will be marked; or why there is no match.
 */
import {useId} from 'react';

import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import type {RecordAi} from '@/hooks/screening/useRecordAi';
import {t} from '@/lib/copy';

type MatchTopProps = Pick<RecordAi, 'top' | 'showNow' | 'retry' | 'buttonRef'>;

export function MatchTop({top, showNow, retry, buttonRef}: MatchTopProps) {
  const id = useId();
  if (top === null) return null;
  if (top.is === 'offer') {
    return (
      <div className="flex flex-col gap-1 px-2 text-[13px]">
        <p className="font-semibold text-foreground">{t('screeningAi', 'afterAnswer')}</p>
        <div className="flex items-center gap-3">
          <Button
            ref={buttonRef}
            type="button"
            variant="outline"
            size="xs"
            className="shrink-0 [@media(pointer:coarse)]:min-h-11"
            aria-describedby={id}
            onClick={showNow}
          >
            {t('screeningAi', 'showNow')}
            <KbdBadge keys={['R']} />
          </Button>
          <p id={id} className="min-w-0 text-xs text-muted-foreground">
            {t('screeningAi', 'showNowMarks')}
          </p>
        </div>
      </div>
    );
  }
  if (top.is === 'failed') {
    return (
      <div className="flex items-center gap-2 px-2 text-[13px] text-foreground">
        <p id={id}>{t('screeningAi', 'notLoaded')}</p>
        <Button type="button" variant="outline" size="xs" aria-describedby={id} onClick={retry}>
          {t('screeningRead', 'retry')}
        </Button>
      </div>
    );
  }
  return top.lines.map((line) => (
    <p key={line} className="px-2 text-[13px] text-foreground">
      {line}
    </p>
  ));
}
