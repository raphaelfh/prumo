/** My last stored answers, newest first, without any AI result; at full text with the reason of an Exclude. A row opens Look again. */
import {useId} from 'react';

import {t} from '@/lib/copy';
import {sourceLabel} from '@/lib/duplicates/groups';
import {recordName} from '@/lib/screening/recordMeta';
import {cn} from '@/lib/utils';
import type {ScreeningRecordRow} from '@/services/screeningService';
import {decisionLabel} from '../ScreeningParts';
import {AnswerMark, type Answer} from './AnswerMark';

export function LastAnswers({rows, onOpen}: {rows: ScreeningRecordRow[]; onOpen: (articleId: string) => void}) {
  const headingId = useId();
  return (
    <section className="@container/answers flex min-w-0 flex-col gap-1">
      <h2 id={headingId} className="text-[13px] font-semibold text-foreground">
        {t('screeningHome', 'lastAnswers')}
      </h2>
      <ul aria-labelledby={headingId} className="flex flex-col">
        {rows.map((row) => {
          const answer = row.my_decision as Answer;
          return (
            <li key={row.assignment_id}>
              <button
                type="button"
                onClick={() => onOpen(row.article_id)}
                className="flex min-h-11 w-full items-center gap-4 rounded-md py-2 text-left text-[13px] hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium text-foreground">{row.title}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {row.first_author
                      ? recordName(row.first_author, row.publication_year, row.title)
                      : row.publication_year}
                  </span>
                </span>
                <span className="hidden w-32 shrink-0 text-muted-foreground @[36rem]/answers:block">
                  {sourceLabel(row.ingestion_source)}
                </span>
                <span
                  className={cn(
                    'flex shrink-0 flex-col text-foreground',
                    row.phase === 'full_text' ? 'w-28 @[36rem]/answers:w-56' : 'w-20',
                  )}
                >
                  <span className="flex items-center gap-1">
                    <AnswerMark answer={answer} />
                    {decisionLabel(answer)}
                  </span>
                  {row.my_exclusion_reason && row.phase === 'full_text' && (
                    <span className="truncate text-xs text-muted-foreground">{row.my_exclusion_reason}</span>
                  )}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
