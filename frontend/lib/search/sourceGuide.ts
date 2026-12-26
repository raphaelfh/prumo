/**
 * What a person who searched a site does to bring its records, with the page that
 * says so: no step and no limit without one.
 */
import type {searchGuide} from '@/lib/copy/searchGuide';
import type {SearchSource} from '@/lib/search/sources';

type GuideKey = keyof typeof searchGuide;

interface SourceGuide {
  steps: readonly GuideKey[];
  /** Null: not confirmed. */
  limit: GuideKey | null;
  pages: readonly {label: GuideKey; url: string}[];
}

export const SOURCE_GUIDE: Record<SearchSource, SourceGuide> = {
  pubmed: {
    steps: ['pubmedRun'],
    limit: 'pubmedLimit',
    pages: [{label: 'pubmedPage', url: 'https://www.ncbi.nlm.nih.gov/books/NBK25499/'}],
  },
  embase: {
    steps: ['embaseTick', 'embaseFormat', 'embaseDownload'],
    limit: 'embaseLimit',
    pages: [{label: 'embasePage', url: 'https://www.elsevier.support/embase/answer/how-do-i-export-my-search-results'}],
  },
  central: {
    steps: ['centralCookies', 'centralSelect', 'centralExport', 'centralFormat'],
    limit: 'centralLimit',
    pages: [{label: 'centralPage', url: 'https://library-guides.ucl.ac.uk/cochrane/export-results'}],
  },
  scopus: {
    steps: ['scopusSelect', 'scopusSignIn', 'scopusFormat', 'scopusExport'],
    limit: 'scopusLimit',
    pages: [{label: 'scopusPage', url: 'https://www.elsevier.support/scopus/answer/how-do-i-export-documents-from-scopus'}],
  },
  wos: {
    steps: ['wosExport', 'wosRange', 'wosContent', 'wosRepeat'],
    limit: 'wosLimit',
    pages: [
      {label: 'wosSavePage', url: 'https://library.bath.ac.uk/web-of-science-all-databases/saving'},
      {label: 'wosPage', url: 'https://library-guides.ucl.ac.uk/web-of-science/exporting'},
    ],
  },
  lilacs: {
    // The portal's own labels, as seen on it on 2026-12-26: results open in "LILACS Plus",
    // which mixes databases.
    steps: ['lilacsFilter', 'lilacsExport', 'lilacsFormat'],
    limit: null,
    pages: [{label: 'lilacsPage', url: 'https://wiki.bireme.org/pt/index.php/Tutorial_de_pesquisa_LILACS'}],
  },
  ictrp: {
    steps: ['ictrpCsv'],
    limit: null,
    pages: [
      {
        label: 'ictrpPage',
        url: 'https://www.who.int/tools/clinical-trials-registry-platform/network/who-data-set/downloading-records-from-the-ictrp-database',
      },
    ],
  },
  clinicaltrials: {steps: [], limit: null, pages: []},
  other: {steps: [], limit: null, pages: []},
};
