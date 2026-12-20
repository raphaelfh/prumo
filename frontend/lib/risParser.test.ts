import {describe, expect, it} from 'vitest';

import {mapRisRecordToArticle, parseRisFile} from '@/lib/risParser';

const FILE = [
  'TY  - JOUR', 'TI  - A trial', 'AU  - Doe, J', 'AU  - Roe, R', 'PY  - 2021', 'DO  - 10.1/abc',
  'KW  - a; b', 'UR  - https://x.org/a', 'UR  - https://x.org/a.pdf', 'ER  - ', '',
].join('\n');

describe('mapRisRecordToArticle', () => {
  it('maps a record to the import payload with no project id and no null-only columns', () => {
    const [record] = parseRisFile(FILE);
    const mapped = mapRisRecordToArticle(record);

    expect(mapped).toMatchObject({
      title: 'A trial',
      authors: ['Doe, J', 'Roe, R'],
      publication_year: 2021,
      doi: '10.1/abc',
      keywords: ['a', 'b'],
      url_landing: 'https://x.org/a',
      url_pdf: 'https://x.org/a.pdf',
      ris_fields: record.fields,
    });
    expect(mapped).not.toHaveProperty('project_id');
    expect(mapped).not.toHaveProperty('ingestion_source');
    expect(mapped).not.toHaveProperty('journal_eissn');
  });
});
