/** The match of one record, in the colours of text: it is no answer. The side of the line only where there is one. */
import {t} from '@/lib/copy';

interface MatchFigureProps {
  match: number;
  aboveLine: boolean | null;
}

export function MatchFigure({match, aboveLine}: MatchFigureProps) {
  return (
    <span className="inline-flex items-baseline gap-1.5 text-[13px]">
      <span className="sr-only">{t('screeningAi', 'title')}</span>{' '}
      <span className="font-medium tabular-nums text-foreground">{match}</span>{' '}
      {aboveLine !== null && (
        <span className="text-muted-foreground">{t('screeningAi', aboveLine ? 'aboveLine' : 'belowLine')}</span>
      )}
    </span>
  );
}
