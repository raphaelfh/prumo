/**
 * What prumo knows of an article, to read: for somebody who may not change it. What the article does
 * not have is left out.
 */
import {useId, type ReactNode} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {RecordLink} from '@/components/screening/RecordMeta';
import {StructuredAbstract} from '@/components/screening/StructuredAbstract';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useOpenArticleFile} from '@/hooks/articles/useOpenArticleFile';
import {useArticleDetail} from '@/hooks/extraction/useArticleDetail';
import {useArticleFilesQuery} from '@/hooks/extraction/useArticleFilesQuery';
import type {Database} from '@/integrations/supabase/types';
import {t} from '@/lib/copy';
import {doiUrl} from '@/lib/doi';
import {pubmedUrl} from '@/lib/screening/recordMeta';
import {formatZoteroItemTypeForDisplay} from '@/lib/zoteroItemTypes';
import {ArticleFileRow, OpenFileButtons} from './ArticleFileRow';
import {ArticleFormLoadingState} from './ArticleFormHeader';

type Article = Database['public']['Tables']['articles']['Row'];
type Detail = readonly [label: string, value: ReactNode];

/** An address as it is written; a link only where it is one of the web. */
const webAddress = (url: string | null): ReactNode =>
  url && <RecordLink href={/^https?:\/\//i.test(url) ? url : null}>{url}</RecordLink>;

const listOf = (items: string[] | null, separator: string): string | undefined => items?.join(separator);

interface DetailGroup {
  title: string;
  details: Detail[];
}

function groupsOf(article: Article): DetailGroup[] {
  const all: DetailGroup[] = [
    {
      title: t('articles', 'basicInfo'),
      details: [
        [t('articles', 'itemTypeLabel'), article.article_type && formatZoteroItemTypeForDisplay(article.article_type)],
        [t('articles', 'authors'), listOf(article.authors, '; ')],
        [t('articles', 'abstract'), article.abstract && <StructuredAbstract abstract={article.abstract} labelLevel="h4" />],
      ],
    },
    {
      title: t('articles', 'publication'),
      details: [
        [t('articles', 'journalTitle'), article.journal_title],
        [t('articles', 'publicationYear'), article.publication_year],
        [t('articles', 'publicationMonth'), article.publication_month],
        [t('articles', 'publicationDay'), article.publication_day],
        [t('articles', 'volume'), article.volume],
        [t('articles', 'issue'), article.issue],
        [t('articles', 'pages'), article.pages],
        [t('articles', 'issnLabel'), article.journal_issn],
        [t('articles', 'formJournalEissn'), article.journal_eissn],
        [t('articles', 'formJournalPublisher'), article.journal_publisher],
      ],
    },
    {
      title: t('articles', 'identifiersLabel'),
      details: [
        [t('articles', 'doi'), article.doi && <RecordLink href={doiUrl(article.doi)}>{article.doi}</RecordLink>],
        [t('articles', 'pmid'), article.pmid && <RecordLink href={pubmedUrl(article.pmid)}>{article.pmid}</RecordLink>],
        [t('articles', 'pmcidLabel'), article.pmcid],
        [t('articles', 'arxivIdLabel'), article.arxiv_id],
        [t('articles', 'piiLabel'), article.pii],
      ],
    },
    {
      title: t('articles', 'additionalInfo'),
      details: [
        [t('articles', 'keywords'), listOf(article.keywords, ', ')],
        [t('articles', 'meshTermsLabel'), listOf(article.mesh_terms, ', ')],
        [t('articles', 'articleUrl'), webAddress(article.url_landing)],
        [t('articles', 'formPdfUrl'), webAddress(article.url_pdf)],
        [t('articles', 'languageLabel'), article.language],
        [t('articles', 'formPublicationStatus'), article.publication_status],
        [t('articles', 'formOpenAccess'), article.open_access && t('articles', 'listYes')],
        [t('articles', 'licenseLabel'), article.license],
        [t('articles', 'studyDesignLabel'), article.study_design],
        [t('articles', 'conflictsOfInterestLabel'), article.conflicts_of_interest],
        [t('articles', 'dataAvailabilityLabel'), article.data_availability],
      ],
    },
  ];
  return all
    .map(({title, details}) => ({title, details: details.filter(([, value]) => Boolean(value))}))
    .filter(({details}) => details.length > 0);
}

function Group({title, children}: {title: string; children: ReactNode}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="space-y-2">
      <h3 id={headingId} className={SECTION_HEADING}>{title}</h3>
      {children}
    </section>
  );
}

function Files({articleId}: {articleId: string}) {
  const {data: files, isError, refetch} = useArticleFilesQuery(articleId);
  const {view, download} = useOpenArticleFile();
  if (files === undefined && !isError) return null;
  return (
    <Group title={t('articles', 'filesLabel')}>
      {files === undefined ? (
        <ErrorState message={t('articles', 'detailsFilesError')} onRetry={() => void refetch()} />
      ) : files.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{t('articles', 'noFilesAddedYet')}</p>
      ) : (
        <ul className="space-y-2">
          {files.map(({id, storageKey, originalFilename: name, fileRole, bytes}) => (
            <ArticleFileRow key={id} name={name} role={fileRole} bytes={bytes}>
              <OpenFileButtons onView={() => void view({storageKey, name})} onDownload={() => void download({storageKey, name})} />
            </ArticleFileRow>
          ))}
        </ul>
      )}
    </Group>
  );
}

export function ArticleDetails({articleId}: {articleId: string}) {
  const {data, isError, refetch} = useArticleDetail(articleId);
  if (data === undefined) {
    return isError
      ? <ErrorState message={t('articles', 'detailsError')} onRetry={() => void refetch()} />
      : <ArticleFormLoadingState />;
  }
  const article = data as Article;
  return (
    <div className="@container/details h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-3xl space-y-6 p-4">
        <h2 className="text-base font-semibold wrap-anywhere">{article.title}</h2>
        {groupsOf(article).map(({title, details}) => (
          <Group key={title} title={title}>
            <dl className="space-y-2 text-[13px]">
              {details.map(([label, value]) => (
                <div key={label} className="grid gap-x-3 @md/details:grid-cols-[9rem_minmax(0,1fr)]">
                  <dt className="text-muted-foreground">{label}</dt>
                  {/* A link is 24px tall: it must not push its text below the other values. */}
                  <dd className="min-w-0 text-foreground wrap-anywhere [&_a]:-my-0.5">{value}</dd>
                </div>
              ))}
            </dl>
          </Group>
        ))}
        <Files articleId={articleId} />
      </div>
    </div>
  );
}
