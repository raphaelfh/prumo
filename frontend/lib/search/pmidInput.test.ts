import {describe, expect, it, vi} from 'vitest';

import {MAX_PMIDS, parsePmidText, readPmidFile} from '@/lib/search/pmidInput';
import {MAX_REFERENCE_FILE_BYTES} from '@/lib/search/referenceFile';

const BOM = String.fromCharCode(0xfeff);

const read = (text: string, name: string) => readPmidFile(new File([text], name));

describe('readPmidFile', () => {
  it('finds a BOM-prefixed quoted PMID header', async () => {
    expect(await read(`${BOM}"PMID","Title"\n"42908551","A"\n"42875467","B"\n`, 'pubmed.csv')).toEqual({
      ok: true,
      pmids: ['42908551', '42875467'],
      withoutPmid: 0,
    });
  });

  it('matches the PMID header case-insensitively, trims values and counts the rows without one', async () => {
    expect(await read('title, pmid \nA, 7 \nB,\n', 'x.csv')).toEqual({ok: true, pmids: ['7'], withoutPmid: 1});
  });

  it.each(['\n', '\r\n'])('reads the PMID of each record of a .nbib, and no PMID a record cites', async (eol) => {
    const nbib = [
      '',
      'PMID- 31452104',
      'OWN - NLM',
      'TI  - Heart failure',
      '      PMID- 9 in adults.',
      'CON - Lancet. 2019. PMID: 5',
      '',
      'PMID- 31452105',
      'TI  - Asthma',
      '',
    ].join(eol);
    expect(await read(nbib, 'set.nbib')).toEqual({ok: true, pmids: ['31452104', '31452105'], withoutPmid: 0});
  });

  it('counts the records of a tagged file that have no PMID', async () => {
    const pmc = 'PMC - PMC1\nPMID- 1\nTI  - A\n\nPMC - PMC2\nTI  - B\n\n';
    expect(await read(pmc, 'pmc.nbib')).toEqual({ok: true, pmids: ['1'], withoutPmid: 1});
  });

  it('reads a list of PMIDs', async () => {
    expect(await read('1\r\n2\r\n', 'pmid-set.txt')).toEqual({ok: true, pmids: ['1', '2'], withoutPmid: 0});
  });

  it('names the format of a file without PMIDs', async () => {
    expect(await read('TY  - JOUR\nAN  - 1\nER  - \n', 'x.txt')).toEqual({ok: false, error: 'format', format: 'ris'});
    expect(await read('Title,DOI\nA,10.1/x\n', 'x.csv')).toEqual({ok: false, error: 'format', format: 'csv'});
  });

  it('refuses a file over the limit without reading it', async () => {
    const file = new File(['PMID\n1\n'], 'big.csv');
    Object.defineProperty(file, 'size', {value: MAX_REFERENCE_FILE_BYTES + 1});
    const bytes = vi.spyOn(file, 'arrayBuffer');
    expect(await readPmidFile(file)).toEqual({ok: false, error: 'file_too_large'});
    expect(bytes).not.toHaveBeenCalled();
  });

  it('says so when the browser cannot read the file', async () => {
    const file = new File(['1'], 'gone.csv');
    vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('NotReadableError'));
    expect(await readPmidFile(file)).toEqual({ok: false, error: 'unreadable'});
  });
});

describe('parsePmidText', () => {
  it('splits on whitespace, commas and semicolons and keeps repeats', () => {
    expect(parsePmidText('1, 2;3\n1')).toEqual({ok: true, pmids: ['1', '2', '3', '1'], withoutPmid: 0});
  });

  it('lists invalid tokens', () => {
    expect(parsePmidText('123 abc 45x')).toEqual({ok: false, error: 'invalid', invalid: ['abc', '45x']});
  });

  it('lists only the first five invalid tokens', () => {
    const result = parsePmidText('a b c d e f g');
    expect(result).toEqual({ok: false, error: 'invalid', invalid: ['a', 'b', 'c', 'd', 'e']});
  });

  it('rejects a PMID longer than ten digits', () => {
    expect(parsePmidText('12345678901')).toEqual({ok: false, error: 'invalid', invalid: ['12345678901']});
  });

  it('caps at 10,000', () => {
    const tokens = (n: number) => Array.from({length: n}, () => '1').join(' ');
    expect(parsePmidText(tokens(MAX_PMIDS))).toMatchObject({ok: true});
    expect(parsePmidText(tokens(MAX_PMIDS + 1))).toEqual({ok: false, error: 'too_many'});
  });

  it('reports empty input', () => {
    expect(parsePmidText('  \n ')).toEqual({ok: false, error: 'empty'});
  });
});
