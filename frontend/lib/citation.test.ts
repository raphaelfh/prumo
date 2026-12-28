import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {describe, expect, it} from 'vitest';

import {citation, CONTRIBUTING_URL, DISCUSSIONS_URL, REPO_URL, SOFTWARE} from './citation';

const DAY = new Date(2026, 11, 7);
const URL_ = 'https://github.com/raphaelfh/prumo';

describe('citation', () => {
  it('writes Vancouver with a fixed English month', () => {
    expect(citation('vancouver', DAY)).toBe(
      `Haddad RF. prumo [software]. 2025 [cited 2026 Dec 7]. Available from: ${URL_}`,
    );
  });

  it('uses the local day, not the UTC day', () => {
    expect(citation('vancouver', new Date(2027, 0, 1, 0, 30))).toContain('[cited 2027 Jan 1]');
    expect(citation('vancouver', new Date(2026, 11, 31, 23, 30))).toContain('[cited 2026 Dec 31]');
  });

  it('writes a BibTeX software entry', () => {
    expect(citation('bibtex', DAY)).toBe(
      [
        '@software{prumo,',
        '  author = {Haddad, Raphael Federicci},',
        '  title = {{prumo}},',
        '  year = {2025},',
        `  url = {${URL_}},`,
        '  urldate = {2026-12-07}',
        '}',
      ].join('\n'),
    );
  });

  it('writes a RIS record', () => {
    expect(citation('ris', DAY)).toBe(
      [
        'TY  - COMP',
        'AU  - Haddad, Raphael Federicci',
        'TI  - prumo',
        'PY  - 2025',
        `UR  - ${URL_}`,
        'Y2  - 2026/12/07/',
        'ER  - ',
      ].join('\n'),
    );
  });

  it('builds the repository addresses from one root', () => {
    expect(REPO_URL).toBe(URL_);
    expect(CONTRIBUTING_URL).toBe(`${URL_}/blob/main/.github/CONTRIBUTING.md`);
    expect(DISCUSSIONS_URL).toBe(`${URL_}/discussions`);
  });
});

describe('CITATION.cff', () => {
  const cff = readFileSync(resolve(__dirname, '../../CITATION.cff'), 'utf8');
  const value = (key: string) =>
    cff.match(new RegExp(`^[ -]*${key}: *"?(.*?)"?$`, 'm'))?.[1];

  it('holds the same values as the app', () => {
    expect(value('title')).toBe(SOFTWARE.title);
    expect(value('family-names')).toBe(SOFTWARE.familyName);
    expect(value('given-names')).toBe(SOFTWARE.givenNames);
    expect(value('license')).toBe(SOFTWARE.license);
    expect(value('repository-code')).toBe(SOFTWARE.url);
    expect(value('url')).toBe(SOFTWARE.url);
  });

  it('claims no version and no DOI', () => {
    expect(cff).not.toMatch(/^\s*(version|doi):/m);
  });
});
