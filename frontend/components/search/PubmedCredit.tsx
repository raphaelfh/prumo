/** Whose data a PubMed result is, with the notice NCBI asks to be shown. */
import {t} from '@/lib/copy';

export function PubmedCredit() {
  return (
    <p className="max-w-[36em] text-muted-foreground">
      {t('search', 'credit')}{' '}
      <a
        className="underline underline-offset-2 hover:text-foreground"
        href="https://www.ncbi.nlm.nih.gov/home/about/policies/"
        target="_blank"
        rel="noreferrer"
      >
        {t('search', 'creditLink')}
      </a>
    </p>
  );
}
