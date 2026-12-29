/** What PubMed says of a query: its count, its reading, what it skipped and what looks wrong. */
import {t} from '@/lib/copy';
import {formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {EARLIER} from '@/lib/search/earlier';
import {tooLargeMessage} from '@/lib/search/searchErrors';
import {cn} from '@/lib/utils';
import type {PubmedCheckRead, QueryWarning} from '@/services/searchService';

const WARNING_COPY = {
  SHORT_WILDCARD: 'warnShortWildcard',
  UNBALANCED_QUOTES: 'warnQuotes',
  UNBALANCED_BRACKETS: 'warnBrackets',
  OPERATOR_IN_PHRASE: 'warnOperator',
} as const satisfies Record<QueryWarning['code'], string>;

interface PubmedCheckResultProps {
  result: PubmedCheckRead;
  /** When PubMed was asked, in milliseconds. */
  askedAt: number;
  /** Said when the result is about an earlier text. */
  outdated: string | null;
  /** Id of that sentence. */
  outdatedId?: string;
  /** Said of a count above the limit, where nothing is run: in place of how to split the text. */
  overLimit?: string;
  /** The reading is shown elsewhere, on demand. */
  withoutReading?: boolean;
}

export function PubmedCheckResult(props: PubmedCheckResultProps) {
  const {result, askedAt, outdated, outdatedId, overLimit, withoutReading} = props;
  const {count, limit, reading, skipped, warnings} = result;
  return (
    <div role="status" className="max-w-[36em] space-y-1 wrap-anywhere">
      {outdated && (
        <p id={outdatedId} className="font-medium text-foreground">
          {outdated}
        </p>
      )}
      <div className={cn('space-y-2', outdated && EARLIER)}>
        <p className="tabular-nums text-muted-foreground">
          <strong className="text-2xl font-semibold text-foreground">{count.toLocaleString('en-US')}</strong>{' '}
          {fill(t('search', count === 1 ? 'resultCountOne' : 'resultCount'), {
            date: formatLocalDate(new Date(askedAt).toISOString()),
          })}
        </p>
        {count > limit && (
          <div className="text-foreground">
            {overLimit ? (
              <p>{overLimit}</p>
            ) : (
              <>
                <p>{tooLargeMessage(count, limit)}</p>
                <p>{t('search', 'tooManySplit')}</p>
              </>
            )}
          </div>
        )}
        {warnings.map(({code, text}) => (
          <p key={`${code}:${text}`} className="text-foreground">
            {/* A function, so a `$` of the query is not read as a pattern. */}
            {t('search', WARNING_COPY[code]).replace('{{text}}', () => text ?? '')}
          </p>
        ))}
        {skipped.length > 0 && (
          <div>
            <p className="text-foreground">
              {skipped.length === 1
                ? t('search', 'resultSkippedOne')
                : fill(t('search', 'resultSkipped'), {n: skipped.length})}
            </p>
            <ul className="text-muted-foreground">
              {skipped.map((phrase, index) => (
                <li key={index}>{phrase}</li>
              ))}
            </ul>
          </div>
        )}
        {reading && !withoutReading && (
          <div>
            <p className="text-muted-foreground">{t('search', 'readAs')}</p>
            <p className="max-h-64 overflow-y-auto whitespace-pre-wrap">{reading}</p>
          </div>
        )}
      </div>
    </div>
  );
}
