/** Whose data a PubMed result is, with the notice NCBI asks to be shown. */
import {COARSE_HIT} from '@/components/ui/touch';
import {t} from '@/lib/copy';

/** `mesh`: with the subject headings of MeSH beside them. */
export function PubmedCredit({mesh = false}: {mesh?: boolean}) {
  return (
    <p className="max-w-[36em] text-muted-foreground">
      {t('search', mesh ? 'creditBoth' : 'credit')}{' '}
      <a
        className={`relative inline-block max-w-full underline underline-offset-2 hover:text-foreground ${COARSE_HIT}`}
        href="https://www.ncbi.nlm.nih.gov/home/about/policies/"
        target="_blank"
        rel="noreferrer"
      >
        {t('search', 'creditLink')}
      </a>
    </p>
  );
}
