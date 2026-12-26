/**
 * What a title/abstract record is, beside its text or under it: authors, journal, year, type,
 * language, identifiers, MeSH and keywords. What the record does not have is left out.
 */
import {useId, type ReactNode} from 'react';

import {t} from '@/lib/copy';
import {doiUrl} from '@/lib/doi';
import {articleTypeChipLabel, languageChipLabel, pubmedUrl} from '@/lib/screening/recordMeta';
import type {ScreeningAssignmentRead} from '@/services/screeningService';

import {RecordLink} from '../RecordMeta';

const AUTHORS_SHOWN = 6;

function authorsText(authors: string[] | null): string | null {
  if (!authors?.length) return null;
  const more = authors.length - AUTHORS_SHOWN;
  // One author more is shorter than saying so.
  if (more <= 1) return authors.join(', ');
  return `${authors.slice(0, AUTHORS_SHOWN).join(', ')} ${t('screeningRead', 'detailAuthorsMore').replace('{{n}}', String(more))}`;
}

export function RecordDetails({article}: {article: ScreeningAssignmentRead['article']}) {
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
