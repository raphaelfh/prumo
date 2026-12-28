/** How to export from the chosen source, its limit, and the pages that say so. */
import {useId} from 'react';

import {Button} from '@/components/ui/button';
import {SECTION_HEADING} from '@/components/ui/typography';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {SOURCE_GUIDE} from '@/lib/search/sourceGuide';
import {searchSourceLabel, type SearchSource} from '@/lib/search/sources';

interface SourceGuideProps {
  source: SearchSource;
  onPaste: () => void;
  onSearchRegister: () => void;
}

export function SourceGuide({source, onPaste, onSearchRegister}: SourceGuideProps) {
  const id = useId();
  const {steps, limit, pages} = SOURCE_GUIDE[source];
  return (
    <section aria-labelledby={id} className="max-w-[36em] space-y-2">
      <h3 id={id} className={SECTION_HEADING}>
        {fill(t('search', 'guideTitle'), {source: searchSourceLabel(source)})}
      </h3>
      {source === 'pubmed' && (
        <>
          <p>{t('search', 'pubmedRunsHere')}</p>
          <Button type="button" variant="outline" size="sm" onClick={onPaste}>
            {t('search', 'pasteOpen')}
          </Button>
        </>
      )}
      {source === 'clinicaltrials' && (
        <>
          <p>{t('register', 'offerRegister')}</p>
          <Button type="button" variant="outline" size="sm" onClick={onSearchRegister}>
            {t('register', 'title')}
          </Button>
        </>
      )}
      {steps.length > 0 && (
        <ol className="list-decimal space-y-1 pl-5">
          {steps.map((step) => (
            <li key={step}>{t('searchGuide', step)}</li>
          ))}
        </ol>
      )}
      <p className="text-muted-foreground">{limit ? t('searchGuide', limit) : t('search', 'limitUnknown')}</p>
      {pages.map((page) => (
        <p key={page.url} className="text-muted-foreground">
          <a
            className="underline underline-offset-2 hover:text-foreground [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center"
            href={page.url}
            target="_blank"
            rel="noreferrer"
          >
            {fill(t('search', 'guidePage'), {page: t('searchGuide', page.label)})}
          </a>
        </p>
      ))}
    </section>
  );
}
