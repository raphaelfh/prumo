/**
 * Pieces every screening surface shares: the centered notice, the busy
 * region, the record body (the reading column) and the decision labels.
 */
import {useId, type ReactNode, type Ref} from 'react';
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import type {ScreeningAssignmentRead, ScreeningDecisionCreate} from '@/services/screeningService';

import {RecordChips, RecordIdentifiers, RecordTerms} from './RecordMeta';
import {StructuredAbstract} from './StructuredAbstract';

type ScreeningArticle = ScreeningAssignmentRead['article'];

export function Notice({title, body, children}: {title: string; body?: string; children?: ReactNode}) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-12 text-center">
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-semibold text-foreground">{title}</h2>
        {body && <p className="max-w-sm text-[13px] text-muted-foreground">{body}</p>}
      </div>
      {children}
    </div>
  );
}

/** A project with no records: records are imported elsewhere, so whoever can import gets one link to Articles. */
export function NoRecords({canImport}: {canImport: boolean}) {
  return (
    <Notice
      title={t('screening', 'noArticlesTitle')}
      body={t('screening', canImport ? 'noArticlesBody' : 'noArticlesViewerBody')}
    >
      {canImport && (
        <Button asChild size="sm">
          <Link to={{search: '?tab=articles'}}>{t('screening', 'noArticlesAction')}</Link>
        </Button>
      )}
    </Notice>
  );
}

export function LoadingState() {
  const labelId = useId();
  return (
    <section aria-busy="true" aria-labelledby={labelId} className="flex flex-col gap-2 p-2">
      <span id={labelId} className="sr-only">
        {t('screening', 'loading')}
      </span>
      <Skeleton className="h-8 w-full" />
      <Skeleton className="h-5 w-2/3" />
      <Skeleton className="h-5 w-1/2" />
    </section>
  );
}

const DECISION_LABEL = {
  include: 'decisionInclude',
  exclude: 'decisionExclude',
  maybe: 'decisionMaybe',
  not_retrieved: 'decisionNotRetrieved',
} as const;

export function decisionLabel(decision: ScreeningDecisionCreate['decision']): string {
  return t('screening', DECISION_LABEL[decision]);
}

/** A record's title. It takes the focus when the record is opened. `large` where it leads a screen of its own. */
export function RecordHeading({
  ref,
  large = false,
  children,
}: {
  ref?: Ref<HTMLHeadingElement>;
  large?: boolean;
  children: ReactNode;
}) {
  return (
    <h2
      ref={ref}
      tabIndex={-1}
      className={cn(
        'rounded-sm font-semibold leading-snug text-foreground focus-visible:outline-2 focus-visible:outline-ring',
        large ? 'text-xl focus-visible:outline-offset-4' : 'text-base',
      )}
    >
      {children}
    </h2>
  );
}

/**
 * The record as read for screening, in a 68ch/15px column: chips, title,
 * byline, identifiers, the abstract (or its absence), then MeSH and keywords.
 * `showTitle={false}` when the caller's header already carries the title
 * (the full-text record).
 */
export function RecordBody({
  article,
  showTitle = true,
  headingRef,
}: {
  article: ScreeningArticle;
  showTitle?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const byline = [article.authors?.join(', '), article.journal_title, article.publication_year]
    .filter((part) => part !== null && part !== undefined && part !== '')
    .join(' · ');
  return (
    <article className="flex w-full min-w-0 max-w-[68ch] flex-col gap-2 text-[15px]">
      <RecordChips article={article} />
      {showTitle && <RecordHeading ref={headingRef}>{article.title}</RecordHeading>}
      {byline && <p className="text-[13px] text-muted-foreground">{byline}</p>}
      <RecordIdentifiers article={article} />
      {article.abstract ? (
        <StructuredAbstract abstract={article.abstract} />
      ) : (
        <p className="italic text-muted-foreground">{t('screening', 'noAbstract')}</p>
      )}
      <RecordTerms article={article} />
    </article>
  );
}
