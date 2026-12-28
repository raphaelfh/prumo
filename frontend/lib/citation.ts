/**
 * How to cite prumo, in three formats. `CITATION.cff` at the repository root
 * holds the same values; `citation.test.ts` fails when they differ.
 */

export const REPO_URL = 'https://github.com/raphaelfh/prumo';
export const CONTRIBUTING_URL = `${REPO_URL}/blob/main/.github/CONTRIBUTING.md`;
export const DISCUSSIONS_URL = `${REPO_URL}/discussions`;

export const SOFTWARE = {
  title: 'prumo',
  familyName: 'Haddad',
  givenNames: 'Raphael Federicci',
  year: 2025,
  license: 'AGPL-3.0-only',
  url: REPO_URL,
} as const;

export type CitationFormat = 'vancouver' | 'bibtex' | 'ris';

// Fixed English: a citation must not follow the browser's language.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function citation(format: CitationFormat, accessed: Date): string {
  const {title, familyName, givenNames, year, url} = SOFTWARE;
  // The person's local day, not the UTC day.
  const y = accessed.getFullYear();
  const month = accessed.getMonth();
  const day = accessed.getDate();
  const mm = String(month + 1).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  const author = `${familyName}, ${givenNames}`;

  switch (format) {
    case 'vancouver': {
      const initials = givenNames.split(' ').map((name) => name[0]).join('');
      return `${familyName} ${initials}. ${title} [software]. ${year} [cited ${y} ${MONTHS[month]} ${day}]. Available from: ${url}`;
    }
    case 'bibtex':
      return [
        `@software{${title},`,
        `  author = {${author}},`,
        `  title = {{${title}}},`,
        `  year = {${year}},`,
        `  url = {${url}},`,
        `  urldate = {${y}-${mm}-${dd}}`,
        '}',
      ].join('\n');
    case 'ris':
      return [
        'TY  - COMP',
        `AU  - ${author}`,
        `TI  - ${title}`,
        `PY  - ${year}`,
        `UR  - ${url}`,
        `Y2  - ${y}/${mm}/${dd}/`,
        'ER  - ',
      ].join('\n');
  }
}
