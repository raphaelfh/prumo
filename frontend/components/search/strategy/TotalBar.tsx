/** The total, kept in sight where the results stand under the concepts, and the way to them. */
import {useRef} from 'react';

import {Button} from '@/components/ui/button';
import type {StrategyCheck} from '@/hooks/search/useStrategyCheck';
import {useMessagesAbove} from '@/hooks/useMessagesAbove';
import {t} from '@/lib/copy';
import {recordsText} from '@/lib/search/recordsText';
import {checkFailureMessage} from '@/lib/search/searchErrors';
import {cn} from '@/lib/utils';

interface TotalBarProps {
  check: StrategyCheck;
  /** By `isOutdated`, as the pane. */
  outdated: boolean;
  onSee: () => void;
}

export function TotalBar({check, outdated, onSee}: TotalBarProps) {
  const {result, checking, failed} = check;
  const bar = useRef<HTMLDivElement>(null);
  useMessagesAbove(bar);

  const says = result
    ? recordsText(result.count, outdated)
    : checking
      ? t('strategy', 'checkingPubmed')
      : failed
        ? checkFailureMessage(failed)
        : t('strategy', 'noTotal');

  return (
    // No live region: the results pane says the same already.
    <div
      ref={bar}
      data-testid="total-bar"
      className="border-t border-border bg-background px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] text-[13px] @[56rem]/strategy:hidden print:hidden"
    >
      <div className="flex items-center justify-between gap-3">
        <p className={cn('min-w-0 tabular-nums', outdated ? 'text-muted-foreground' : 'text-foreground')}>{says}</p>
        <Button variant="outline" size="sm" className="shrink-0" onClick={onSee}>
          {t('strategy', 'seeThem')}
        </Button>
      </div>
    </div>
  );
}
