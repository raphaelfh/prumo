import {describe, expect, it} from 'vitest';

import {fileFormat} from '@/lib/search/referenceFile';

const BOM = String.fromCharCode(0xfeff);
const NBIB = 'PMID- 31452104\nOWN - NLM\nTI  - Heart failure\n      in adults.\nAB  - See PMID: 1.\n\n';

describe('fileFormat', () => {
  it.each([
    ['RIS', 'refs.ris', 'TY  - JOUR\nTI  - A\nER  - \n', 'ris'],
    ['RIS with a byte-order mark and one space', 'refs.ris', `${BOM}TY - JOUR\r\nTI - A\r\nER -\r\n`, 'ris'],
    ['RIS after a line of its own', 'refs.txt', 'Provider: X\n\nTY  - JOUR\nER  - \n', 'ris'],
    ['the .nbib of PubMed', 'set.nbib', NBIB, 'pubmed'],
    ['the PubMed format, saved as .txt', 'pubmed-heart-set.txt', `\n${NBIB}`, 'pubmed'],
    ['the CSV of PubMed', 'csv-heart-set.csv', `${BOM}"PMID","Title"\n"1","A"\n`, 'pubmed'],
    ['a table with a PMID column further on', 'x.csv', 'Title;pmid\nA;1\n', 'pubmed'],
    ['the PMID format of PubMed', 'pmid-heart-set.txt', '31452104\n31452105\n', 'pubmed'],
    ['BibTeX', 'refs.bib', '% made by Mendeley\n@article{smith2020,\n  title = {A},\n  pmid = {1},\n}\n', 'bibtex'],
    ['EndNote tagged', 'refs.enw', '%0 Journal Article\n%T A\n', 'endnoteExport'],
    ['an EndNote library', 'My library.enl', '\u0001\u0002', 'endnoteLibrary'],
    ['XML', 'refs.xml', '<?xml version="1.0"?><xml><records/></xml>', 'xml'],
    ['a table without PMIDs', 'scopus.csv', 'Authors,Title,DOI\nA,B,10.1/x\n', 'csv'],
    ['Excel', 'refs.xlsx', 'PK\u0003\u0004', 'excel'],
    ['a PDF', 'paper.pdf', '%PDF-1.7\n1 0 obj', 'pdf'],
    ['the summary of PubMed', 'summary-heart-set.txt', '1: Smith J. Heart failure. Lancet. 2020. PMID: 31452104.\n', 'pubmedText'],
    ['plain text', 'notes.txt', 'Some notes.\n', 'unknown'],
    ['a RIS file with no record', 'refs.ris', 'nothing here\n', 'unknown'],
    ['an empty file', 'refs.ris', '', 'unknown'],
  ])('%s', (_, name, text, format) => {
    expect(fileFormat(name, text)).toBe(format);
  });

  it('believes the content, not the name', () => {
    expect(fileFormat('refs.ris', NBIB)).toBe('pubmed');
    expect(fileFormat('set.nbib', 'TY  - JOUR\nER  - \n')).toBe('ris');
    expect(fileFormat('refs.txt', '@article{a,\n}')).toBe('bibtex');
    expect(fileFormat('refs.ris', '%PDF-1.4')).toBe('pdf');
  });

  it('does not take a PMID an abstract cites for a PubMed file', () => {
    expect(fileFormat('refs.bib', '@article{a, note = {PMID: 1}}')).toBe('bibtex');
  });
});
