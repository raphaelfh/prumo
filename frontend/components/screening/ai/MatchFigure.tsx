/** The match of one record, in the colours of text: it is no answer. The side of the line only where there is one. */
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

interface MatchFigureProps {
  match: number;
  aboveLine: boolean | null;
  /** Its name is in sight: nothing beside it says what the number is. */
  isNamed?: boolean;
  /** On the open record, named too. */
  isLarge?: boolean;
}

export function MatchFigure({match, aboveLine, isNamed = false, isLarge = false}: MatchFigureProps) {
  return (
    <span className="inline-flex flex-wrap items-baseline gap-x-1.5 text-[13px]">
      <span className={isNamed || isLarge ? 'text-foreground' : 'sr-only'}>{t('screeningAi', 'title')}</span>{' '}
      <span className={cn('tabular-nums text-foreground', isLarge ? 'text-2xl font-semibold' : 'font-medium')}>
        {match}
      </span>{' '}
      {aboveLine !== null && (
        <span className="text-muted-foreground">{t('screeningAi', aboveLine ? 'aboveLine' : 'belowLine')}</span>
      )}
    </span>
  );
}
