import {describe, expect, it} from 'vitest';

import {decodeRisFile, mapRisRecordToArticle, parseRisFile} from '@/lib/risParser';

const FILE = [
  'TY  - JOUR', 'TI  - A trial', 'AU  - Doe, J', 'AU  - Roe, R', 'PY  - 2021', 'DO  - 10.1/abc',
  'KW  - a; b', 'UR  - https://x.org/a', 'UR  - https://x.org/a.pdf', 'ER  - ', '',
].join('\n');

const text = (...lines: string[]) => lines.join('\n');
/** The first record of a file that holds these lines between TY and ER. */
const parsed = (...lines: string[]) => parseRisFile(text('TY  - JOUR', ...lines, 'ER  - ')).records[0];
const mapped = (...lines: string[]) => mapRisRecordToArticle(parsed(...lines));
const bytes = (...values: number[]) => new Uint8Array(values).buffer;
const EMBASE = 'UR  - https://www.embase.com/search/results?id=L1';
const SCOPUS = 'UR  - https://www.scopus.com/inward/record.uri?eid=2-s2.0-1';
const BVS = 'DP  - https://pesquisa.bvsalud.org';

describe('mapRisRecordToArticle', () => {
  it('maps a record to the import payload with no project id and no null-only columns', () => {
    const [record] = parseRisFile(FILE).records;
    const article = mapRisRecordToArticle(record);

    expect(article).toMatchObject({
      title: 'A trial',
      authors: ['Doe, J', 'Roe, R'],
      publication_year: 2021,
      doi: '10.1/abc',
      keywords: ['a', 'b'],
      url_landing: 'https://x.org/a',
      url_pdf: 'https://x.org/a.pdf',
      ris_fields: record.fields,
    });
    expect(article).not.toHaveProperty('project_id');
    expect(article).not.toHaveProperty('ingestion_source');
    expect(article).not.toHaveProperty('journal_eissn');
  });

  it('takes the title from the first TI, else T1, else ST, never from T2 or T3', () => {
    expect(mapped('ST  - Short', 'T1  - Primary', 'TI  - Main', 'TI  - Second').title).toBe('Main');
    expect(mapped('ST  - Short', 'T1  - Primary').title).toBe('Primary');
    expect(mapped('ST  - Short').title).toBe('Short');
    expect(mapped('T2  - A journal', 'T3  - A series').title).toBe('');
  });

  it('joins repeated AB and reads N2 only when there is no AB', () => {
    expect(mapped('AB  - One.', 'AB  - Two.').abstract).toBe('One.\n\nTwo.');
    expect(mapped('N2  - Notes.', 'AB  - One.').abstract).toBe('One.');
    expect(mapped('N2  - Notes.').abstract).toBe('Notes.');
    expect(mapped('TI  - x').abstract).toBeNull();
  });

  it('counts A1 and AU, the first tag of the record first, each name once', () => {
    expect(mapped('A1  - Doe, J', 'AU  - Roe, R', 'AU  - Doe, J').authors).toEqual(['Doe, J', 'Roe, R']);
    expect(mapped('AU  - Roe, R', 'A1  - Doe, J').authors).toEqual(['Roe, R', 'Doe, J']);
    expect(mapped('TI  - x').authors).toBeNull();
  });

  it('takes the year from PY, else Y1, else DA, and the journal from T2, JF, JO, JA, J2', () => {
    expect(mapped('PY  - 2021///').publication_year).toBe(2021);
    expect(mapped('DA  - 2018', 'Y1  - 2019/05/01')).toMatchObject({publication_year: 2019, publication_month: 5});
    expect(mapped('DA  - 03/04/2018').publication_year).toBe(2018);
    const journals = ['T2  - a', 'JF  - b', 'JO  - c', 'JA  - d', 'J2  - e'];
    for (const [i, value] of ['a', 'b', 'c', 'd', 'e'].entries()) {
      expect(mapped(...journals.slice(i).reverse()).journal_title).toBe(value);
    }
  });

  it('strips the DOI prefix and falls back to a doi.org link in L2, then UR', () => {
    for (const value of ['https://doi.org/10.1/x', 'http://dx.doi.org/10.1/x', 'doi:10.1/x']) {
      expect(mapped(`DO  - ${value}`).doi).toBe('10.1/x');
    }
    expect(mapped('UR  - https://doi.org/10.1/ur', 'L2  - https://doi.org/10.1/l2').doi).toBe('10.1/l2');
    expect(mapped('L2  - https://x.org/a', 'UR  - https://x.org/b', 'UR  - https://doi.org/10.1/ur').doi).toBe('10.1/ur');
    expect(mapped('UR  - https://x.org/10.1/x').doi).toBeNull();
  });

  it('reads the PubMed id from the tag each site uses, and from no other', () => {
    expect(mapped(EMBASE, 'C5  - 31234567').pmid).toBe('31234567');
    expect(mapped(SCOPUS, 'C2  - 31234567').pmid).toBe('31234567');
    expect(mapped(SCOPUS, 'C2  - PMC1234').pmid).toBeNull();
    expect(mapped(SCOPUS, 'C2  - 123456789').pmid).toBeNull();
    expect(mapped(BVS, 'DB  - MEDLINE', 'ID  - mdl-31234567').pmid).toBe('31234567');
    expect(mapped(BVS, 'DB  - MEDLINE', 'ID  - 31234567').pmid).toBe('31234567');
    expect(mapped(BVS, 'DB  - LILACS', 'ID  - 31234567').pmid).toBeNull();
    expect(mapped('DP  - pesquisa.bvsalud.org', 'DB  - MEDLINE', 'ID  - mdl-31234567').pmid).toBe('31234567');
    for (const provider of ['https://x.org/?from=bvsalud.org', 'https://bvsalud.org.x.org', 'https://notbvsalud.org']) {
      expect(mapped(`DP  - ${provider}`, 'DB  - MEDLINE', 'ID  - 31234567').pmid).toBeNull();
    }
    expect(mapped('SF  - ClinicalTrials.gov', 'C2  - 31234567', 'C5  - 31234567').pmid).toBeNull();
    expect(mapped('UR  - https://x.org/?from=scopus.com', 'C2  - 31234567').pmid).toBeNull();
    expect(mapped('PM  - 31234567').pmid).toBe('31234567');
  });

  it('does not read M1 as the issue', () => {
    expect(mapped(EMBASE, 'M1  - 4').issue).toBeNull();
  });

  it('keeps a comma inside a keyword and splits on a semicolon', () => {
    expect(mapped('KW  - Diabetes Mellitus, Type 2').keywords).toEqual(['Diabetes Mellitus, Type 2']);
    expect(mapped('KW  - a; b').keywords).toEqual(['a', 'b']);
  });
});

describe('what a real BVS export showed', () => {
  it('item 2: decodes character references once in title, abstract, keywords, authors and journal', () => {
    const article = mapped(
      'TI  - p &lt; 0.05 &amp; &#945; &#x3B2; &#8805; 2',
      'AB  - A &gt; B, R&D, A & B, &unknown; &constructor; &amp;lt; <sup>2</sup>',
      'AB  - Jos&eacute; &Omega; &nbsp;end',
      'KW  - a &lt; b; c &amp; d',
      'AU  - Mu&ntilde;oz, J',
      'AU  - Muñoz, J',
      'JO  - Science &amp; health',
    );
    expect(article).toMatchObject({
      title: 'p < 0.05 & α β ≥ 2',
      abstract: 'A > B, R&D, A & B, &unknown; &constructor; &lt; <sup>2</sup>\n\nJosé Ω \u00a0end',
      keywords: ['a < b', 'c & d'],
      authors: ['Muñoz, J'],
      journal_title: 'Science & health',
    });
    expect(article.ris_fields.TI).toEqual(['p &lt; 0.05 &amp; &#945; &#x3B2; &#8805; 2']);
  });

  it('item 2: keeps a semicolon written as a reference inside its keyword', () => {
    expect(mapped('KW  - a&#59;b; c &#x3B; d;e').keywords).toEqual(['a;b', 'c ; d', 'e']);
    // A name that is not decoded is text, and its semicolon separates as any other.
    expect(mapped('KW  - R&D; &unknown; f').keywords).toEqual(['R&D', '&unknown', 'f']);
  });

  it('item 2: keeps a doubly encoded reference inside its keyword', () => {
    expect(mapped('KW  - a &amp;lt; b; &amp;#59;c; &#38;#x3B;d').keywords).toEqual(['a &lt; b', '&#59;c', '&#x3B;d']);
    // An encoded "&" before a word that is no reference leaves the separator alone.
    expect(mapped('KW  - R&amp;D; e').keywords).toEqual(['R&D', 'e']);
  });

  it('item 2: leaves a reference to no storable character as it is', () => {
    const value = '&#0; &#55296; &#x110000; &#99999999; &lt &;';
    expect(mapped(`TI  - ${value}`).title).toBe(value);
  });

  it('item 2: maps 16,000 records with entities', () => {
    const file = text(...Array.from({length: 16_000}, (_, i) => text(
      'TY  - JOUR', `TI  - Study ${i} &amp; more`, 'AB  - p &lt; 0.05 &#8805; &#945;', 'KW  - a &gt; b', 'ER  - ',
    )));
    const articles = parseRisFile(file).records.map(mapRisRecordToArticle);
    expect(articles).toHaveLength(16_000);
    expect(articles[15_999]).toMatchObject({title: 'Study 15999 & more', abstract: 'p < 0.05 ≥ α', keywords: ['a > b']});
  });

  it('item 3: only an address that says pdf is the PDF', () => {
    expect(mapped('UR  - https://x.org/a', 'UR  - https://doi.org/10.1/x')).toMatchObject({
      url_landing: 'https://x.org/a',
      url_pdf: null,
    });
    expect(mapped('UR  - https://x.org/a', 'UR  - https://x.org/b', 'UR  - https://x.org/PDF/c').url_pdf).toBe('https://x.org/PDF/c');
    expect(mapped('UR  - https://x.org/a.pdf')).toMatchObject({url_landing: 'https://x.org/a.pdf', url_pdf: 'https://x.org/a.pdf'});
  });

  it('item 4: reads mdl- ids of the BVS portal as PubMed ids in any database', () => {
    expect(mapped(BVS, 'DB  - PubMed-not-MEDLINE', 'ID  - mdl-31234567').pmid).toBe('31234567');
    expect(mapped(BVS, 'ID  - mdl-31234567').pmid).toBe('31234567');
    expect(mapped(BVS, 'DB  - PubMed-not-MEDLINE', 'ID  - 31234567').pmid).toBeNull();
    expect(mapped(BVS, 'DB  - LILACS', 'ID  - lil-31234567').pmid).toBeNull();
    expect(mapped('DP  - https://x.org', 'ID  - mdl-31234567').pmid).toBeNull();
  });
});

describe('parseRisFile', () => {
  it('joins a wrapped title and an indented wrapped abstract with one space', () => {
    const article = mapped('TI  - A very long', 'title', 'AB  - First part', '   second part', '', '   third part');
    expect(article.title).toBe('A very long title');
    expect(article.abstract).toBe('First part second part third part');
  });

  it('reads an untagged line after KW, AU, A1 or UR as a new value', () => {
    const record = parsed('KW  - one', 'two', 'AU  - Doe, J', 'Roe, R', 'A1  - Poe, E', 'Loe, L', 'UR  - https://a', 'https://b');
    expect(record.fields).toMatchObject({
      KW: ['one', 'two'],
      AU: ['Doe, J', 'Roe, R'],
      A1: ['Poe, E', 'Loe, L'],
      UR: ['https://a', 'https://b'],
    });
  });

  it('reads one space before the dash, CR line ends and a byte-order mark as the plain file', () => {
    const plain = ['TY  - JOUR', 'TI  - A trial', 'AU  - Doe, J', 'ER  - ', ''];
    const expected = parseRisFile(text(...plain));
    expect(expected.records).toHaveLength(1);
    expect(parseRisFile(plain.map((line) => line.replace('  -', ' -')).join('\n'))).toEqual(expected);
    expect(parseRisFile(plain.join('\r'))).toEqual(expected);
    expect(parseRisFile(`\uFEFF${text(...plain)}`)).toEqual(expected);
  });

  it('takes any tag with two spaces and only a RIS tag with one', () => {
    const record = parsed('ZZ  - two spaces', 'AB  - Patients', 'ZZ - one space');
    expect(record.fields.ZZ).toEqual(['two spaces']);
    expect(record.fields.AB).toEqual(['Patients ZZ - one space']);
  });

  it.each([
    [['SP  - https://bvs.example/a.pdf', 'EP  - 12'], '12'],
    [['SP  - 7', 'EP  - http://bvs.example/a.pdf'], '7'],
    [['SP  - HTTPS://bvs.example/a.pdf', 'EP  - www.bvs.example/a'], null],
    [['SP  - https://bvs.example/a.pdf', 'SP  - 7', 'EP  - 12'], '7-12'],
    [['SP  - e1003:2', 'EP  - S14'], 'e1003:2-S14'],
  ])('a link in SP or EP is not a page: %j', (lines, pages) => {
    const record = mapped(...lines);
    expect(record.pages).toBe(pages);
    // The raw tags keep what the file says.
    expect([...(record.ris_fields?.SP ?? []), ...(record.ris_fields?.EP ?? [])]).toEqual(lines.map((l) => l.slice(6)));
  });

  it('a wrapped line that looks like a tag stays text', () => {
    expect(mapped('AB  - Patients had a', 'CT - scan of the chest').abstract).toBe('Patients had a CT - scan of the chest');
  });

  it('keeps the Ovid lines around a record out of every value', () => {
    const file = parseRisFile(text(
      '<1>', 'TY  - JOUR', 'T1  - One', 'ER  - ', 'Journal of Things. 2020.', 'https://ovidsp.example/1', '',
      '<2>', 'TY  - JOUR', 'T1  - Two', 'ER  - ', 'Journal of Things. 2021.', 'https://ovidsp.example/2',
    ));
    expect(file.records.map((r) => r.fields)).toEqual([{TY: ['JOUR'], T1: ['One']}, {TY: ['JOUR'], T1: ['Two']}]);
    expect(file.unreadLines).toEqual([]);
  });

  it('starts a new record at a TY with no ER before it and needs no last ER', () => {
    const file = parseRisFile(text('TY  - JOUR', 'TI  - One', 'TY  - BOOK', 'TI  - Two'));
    expect(file.records.map((r) => r.fields.TI)).toEqual([['One'], ['Two']]);
  });

  it('lists the lines it cannot read, with their file line, and joins them to nothing', () => {
    const file = parseRisFile(text(
      'DO  - 10.1/lost', 'TY  - JOUR', 'loose', 'TI- Broken', 'AB  - Fine', 'AB – Broken', 'wrapped tail', 'ER  - ',
      `AU  - ${'x'.repeat(300)}`,
    ));
    expect(file.records.map((r) => r.fields)).toEqual([{TY: ['JOUR'], AB: ['Fine']}]);
    expect(file.unreadLines).toEqual([
      {line: 1, text: 'DO  - 10.1/lost'},
      {line: 3, text: 'loose'},
      {line: 4, text: 'TI- Broken'},
      {line: 6, text: 'AB – Broken'},
      {line: 7, text: 'wrapped tail'},
      {line: 9, text: `AU  - ${'x'.repeat(194)}`},
    ]);
  });

  it('lists a tag line with no space after its dash, and keeps wrapped text that has one inside', () => {
    const file = parseRisFile(text('TY  - JOUR', 'TI  - A', 'PY  -2020', 'DO  -10.1/x', 'AB  - Lysis is', 'C3-mediated', 'ER  - '));
    expect(file.records[0].fields).toEqual({TY: ['JOUR'], TI: ['A'], AB: ['Lysis is C3-mediated']});
    expect(file.unreadLines).toEqual([{line: 3, text: 'PY  -2020'}, {line: 4, text: 'DO  -10.1/x'}]);
  });

  it('joins a wrapped value that starts on the next line, and each of two in one tag', () => {
    expect(parsed('AB  - ', 'one', 'two', 'AB  - three', 'four').fields.AB).toEqual(['one two', 'three four']);
  });

  it('keeps a wrapped value open at the end of the file, at a TY and at an unread line', () => {
    const file = parseRisFile(text('TY  - JOUR', 'TI  - a', 'b', 'TY  - JOUR', 'TI  - c', 'd', 'TI- x', 'TY  - JOUR', 'TI  - e', 'f'));
    expect(file.records.map((r) => r.fields.TI)).toEqual([['a b'], ['c d'], ['e f']]);
  });

  it('reads one very long wrapped value in linear time', () => {
    const lines = Array.from({length: 90_000}, () => 'x'.repeat(22));
    const start = performance.now();
    const [record] = parseRisFile(text('TY  - JOUR', 'AB  - x', ...lines)).records;
    expect(record.fields.AB[0]).toHaveLength(1 + 90_000 * 23);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it('gives each record the file line of its TY', () => {
    const lines = ['TY  - JOUR', 'TI  - One', 'ER  - ', '', 'TY  - JOUR', 'ER  - '];
    for (const end of ['\n', '\r\n']) {
      expect(parseRisFile(lines.join(end)).records.map((r) => r.line)).toEqual([1, 5]);
    }
  });
});

describe('decodeRisFile', () => {
  it('reads UTF-8 with and without the byte-order mark', () => {
    expect(decodeRisFile(bytes(0xc3, 0xa9))).toEqual({text: 'é', encoding: 'utf-8'});
    expect(decodeRisFile(bytes(0xef, 0xbb, 0xbf, 0xc3, 0xa9))).toEqual({text: 'é', encoding: 'utf-8'});
  });

  it('reads UTF-16 by its mark, else Windows-1252', () => {
    expect(decodeRisFile(bytes(0xff, 0xfe, 0xe9, 0x00))).toEqual({text: 'é', encoding: 'utf-16'});
    expect(decodeRisFile(bytes(0xfe, 0xff, 0x00, 0xe9))).toEqual({text: 'é', encoding: 'utf-16'});
    expect(decodeRisFile(bytes(0xe9))).toEqual({text: 'é', encoding: 'windows-1252'});
  });

  it('removes NUL characters', () => {
    expect(decodeRisFile(bytes(0x54, 0x00, 0x59, 0x00))).toEqual({text: 'TY', encoding: 'utf-8'});
  });
});

describe('parseRisFile separators', () => {
  it('reads a tag line whose value holds U+2028 or U+2029', () => {
    const file = parseRisFile(text('TY  - JOUR', 'AB  - one\u2028two\u2029three', 'ER  - '));

    expect(file.records[0].fields.AB).toEqual(['one\u2028two\u2029three']);
    expect(file.unreadLines).toEqual([]);
  });
});
