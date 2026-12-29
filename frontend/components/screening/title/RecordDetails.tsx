/**
 * What a record is, beside its text or under it: authors, journal, year, type, language,
 * identifiers, MeSH and keywords. What the record does not have is left out. At full text the
 * abstract goes with them, and with a PDF both are folded under the criteria.
 */
import {ChevronRight} from 'lucide-react';
import {useContext, useId, useLayoutEffect, useRef, useState, type ReactNode} from 'react';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {findScrollParent, scrollIntoPane} from '@/lib/runs/paneScroll';
import {doiUrl} from '@/lib/doi';
import {cn} from '@/lib/utils';
import {articleTypeChipLabel, languageChipLabel, pubmedUrl} from '@/lib/screening/recordMeta';
import type {ScreeningAssignmentRead} from '@/services/screeningService';

import {RecordLink} from '../RecordMeta';
import {StructuredAbstract} from '../StructuredAbstract';
import {MarkedText} from '../terms/MarkedText';
import {MarksContext} from '../terms/termLines';

const AUTHORS_SHOWN = 6;

export function authorsText(authors: string[] | null): string | null {
  if (!authors?.length) return null;
  const more = authors.length - AUTHORS_SHOWN;
  // One author more is shorter than saying so.
  if (more <= 1) return authors.join(', ');
  return `${authors.slice(0, AUTHORS_SHOWN).join(', ')} ${t('screeningRead', 'detailAuthorsMore').replace('{{n}}', String(more))}`;
}

type Article = ScreeningAssignmentRead['article'];

const withTerms = (text: string, _earlier: readonly string[], start: number) => (
  <MarkedText text={text} source="abstract" start={start} />
);

export function RecordAbstract({article}: {article: Article}) {
  const hint = useContext(MarksContext)?.hint;
  return article.abstract ? (
    <>
      <StructuredAbstract abstract={article.abstract} renderText={withTerms} />
      {hint && <p className="text-[13px] text-muted-foreground">{t('keyTerms', 'selectHint')}</p>}
    </>
  ) : (
    <p className="text-muted-foreground">{t('screening', 'noAbstract')}</p>
  );
}

interface AbstractAndDetailsProps {
  article: Article;
  /** What people answered with: the reasons and notes. */
  given?: ReactNode;
  children?: ReactNode;
}

/** Under the criteria of a full text. It stays as the person left it from record to record. */
export function AbstractAndDetails({article, given, children}: AbstractAndDetailsProps) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  // It is the last thing in its pane, so what opens would be under the edge.
  useLayoutEffect(() => {
    const button = buttonRef.current;
    if (open && button && findScrollParent(button)) scrollIntoPane(button);
  }, [open]);
  return (
    <div className="flex flex-col items-start gap-3 border-t border-border/40 pt-2 text-[13px]">
      <Button
        ref={buttonRef}
        type="button"
        variant="ghost"
        size="sm"
        className="gap-1"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        <ChevronRight aria-hidden="true" className={cn(open && 'rotate-90')} />
        {t('screeningRead', 'abstractAndDetails')}
      </Button>
      <div id={id} hidden={!open} className={cn('w-full min-w-0 flex-col gap-3 px-2.5 pb-2 wrap-anywhere [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0', open && 'flex')}>
        {open && (
          <>
            {children}
            {given}
            <RecordAbstract article={article} />
            <RecordDetails article={article} />
          </>
        )}
      </div>
    </div>
  );
}

export function RecordDetails({article}: {article: Article}) {
  const headingId = useId();
  const pmid = article.pmid?.trim() || null;
  const doi = article.doi?.trim() || null;
  const details: Array<[string, ReactNode]> = [
    [t('screeningRead', 'detailAuthors'), authorsText(article.authors)],
    [t('screeningRead', 'detailJournal'), article.journal_title],
    [t('screeningRead', 'detailYear'), article.publication_year],
    [t('screeningRead', 'detailType'), articleTypeChipLabel(article.article_type)],
    [t('screeningRead', 'detailLanguage'), languageChipLabel(article.language)],
    [t('screening', 'pmidLabel'), pmid && <RecordLink href={pubmedUrl(pmid)}>{pmid}</RecordLink>],
    [t('screening', 'doiLabel'), doi && <RecordLink href={doiUrl(doi)}>{doi}</RecordLink>],
    [t('screening', 'meshLabel'), article.mesh_terms?.join(', ')],
    [t('screening', 'keywordsLabel'), article.keywords?.join(', ')],
  ];
  const shown = details.filter(([, value]) => value !== null && value !== undefined && value !== '');
  if (shown.length === 0) return null;
  return (
    <aside
      aria-labelledby={headingId}
      className="min-w-0 border-t border-border/40 pt-4 @[50rem]/record:border-t-0 @[50rem]/record:pt-1"
    >
      <h3 id={headingId} className="sr-only">
        {t('screeningRead', 'details')}
      </h3>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[13px] @[35rem]/record:grid-cols-3 @[50rem]/record:grid-cols-1">
        {shown.map(([label, value]) => (
          <div key={label} className="min-w-0">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            {/* A link is 24px tall: it must not push its text below the other values. */}
            <dd className="text-foreground wrap-anywhere [&_a]:-my-0.5">{value}</dd>
          </div>
        ))}
      </dl>
    </aside>
  );
}
