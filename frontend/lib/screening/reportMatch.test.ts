/** Real PDFs, written here and read by PDF.js: what is proposed for a file, and what never is. */
import {describe, expect, it, vi} from 'vitest';

vi.mock('pdfjs-dist', () => import('pdfjs-dist/legacy/build/pdf.mjs'));
vi.mock('@/lib/pdf-worker', () => ({PDF_WORKER_SRC: './pdf.worker.mjs'}));

import {readFirstPage} from '@/lib/pdfFirstPage';
import {pdfFile, type PdfText} from '@/test/helpers/pdf';

import {matchReport} from './reportMatch';

const report = (article_id: string, title: string, more: Partial<Parameters<typeof matchReport>[2][number]> = {}) => ({
  article_id,
  title,
  doi: null,
  pmid: null,
  first_author: null,
  publication_year: null,
  has_pdf: false,
  ...more,
});

const ADULTS = 'Effect of early goal-directed therapy on mortality in adults with septic shock';
const ASPIRIN = 'Aspirin for primary prevention of cardiovascular events in people with diabetes mellitus';
const ZINC = 'Zinc supplementation for acute diarrhoea in young children';

const REPORTS = [
  report('adults', ADULTS, {doi: '10.1016/S0140-6736(18)30183-5', pmid: '30183501', first_author: 'Barros, Ana', publication_year: 2018}),
  report('children', ADULTS.replace('adults', 'children'), {doi: 'https://doi.org/10.1016/j.jcrc.2019.01.002'}),
  report('aspirin', ASPIRIN, {first_author: 'Khan, Omar', publication_year: 2018}),
  report('plos1', 'Transfusion thresholds after surgery. Part 1: cardiac procedures', {doi: '10.1371/journal.pone.0101234'}),
  report('plos2', 'Transfusion thresholds after surgery. Part 2: orthopaedic procedures', {doi: '10.1371/journal.pone.0123456'}),
  report('steroids', 'Hydrocortisone plus fludrocortisone for adults with septic shock', {doi: '10.1056/NEJMoa1705716'}),
  report('co2', 'Permissive hypercapnia and CO2 removal in acute respiratory distress'),
  report('interferon', 'Interferon β-1a for severe influenza in adults <i>in vitro</i> & in clinics.'),
  report('protocol', 'Study protocol for a pragmatic trial of nurse-led sepsis screening', {doi: '10.1186/s13063-016-1234-5'}),
  report('cochrane', 'Continuous positive airway pressure in preterm infants', {doi: '10.1002/14651858.CD001234.pub2'}),
  report('zinc1', ZINC, {doi: '10.1093/ajcn/nqaa012'}),
  report('zinc2', ZINC),
  report('editorial', 'Editorial'),
  report('has', 'Balanced crystalloids versus saline in critically ill adults with trauma', {has_pdf: true}),
];

const BODY = Array.from({length: 24}, (_, line): PdfText => ({
  text: 'We enrolled consecutive adults admitted to twelve centres between 2011 and 2016',
  at: [50, 500 - 12 * line],
  size: 9,
}));

/** A first page: what stands over the title, the title in lines of 42 letters, and the text. */
function page(title: string, {over = 'Original article', foot = ''} = {}): PdfText[] {
  const lines = title.match(/.{1,42}(?:\s|$)/g) ?? [];
  return [
    {text: 'Journal of Intensive Care Medicine', at: [50, 770], size: 22},
    {text: over, at: [50, 735], size: 10},
    ...lines.map((text, line): PdfText => ({text: text.trim(), at: [50, 700 - 20 * line], size: 17})),
    {text: 'A Barros, M Smith, J Doe', at: [50, 590], size: 10},
    ...BODY,
    {text: foot, at: [50, 40], size: 7},
  ];
}
const SCAN: PdfText[] = [];

async function proposed(name: string, texts: PdfText[], details?: Record<string, string>) {
  const read = await readFirstPage(pdfFile(name, texts, details));
  // A page that was not read would make every "nothing is proposed" true.
  expect(read.blocks.length > 0).toBe(texts.length > 0);
  const match = matchReport(name, read, REPORTS);
  if (match.kind === 'unmatched') return null;
  return match.kind === 'matched' ? `${match.articleId} by ${match.why}` : match.articleIds;
}

describe('the report of a PDF', () => {
  it.each<[string, string, PdfText[], string]>([
    ['the DOI in the name, as a publisher writes it', '10.1016_S0140-6736(18)30183-5.pdf', SCAN, 'adults by doiName'],
    ['the DOI in the name, as an address', '10.1016%2Fj.jcrc.2019.01.002.pdf', SCAN, 'children by doiName'],
    ['the end of the DOI in the name', 'journal.pone.0123456 (1).pdf', SCAN, 'plos2 by doiName'],
    ['the PMID in the name', 'PMID 30183501.pdf', SCAN, 'adults by pmidName'],
    ['the PMID as the name', '30183501.pdf', SCAN, 'adults by pmidName'],
    ['a name from Zotero, cut at the end', `Khan et al. - 2018 - ${ASPIRIN.slice(0, 60)}.pdf`, SCAN, 'aspirin by titleName'],
    ['the title in the name', `${ASPIRIN.replaceAll(' ', '_')}.pdf`, SCAN, 'aspirin by titleName'],
    ['title over lines, DOI at the foot', 'main.pdf', page(ADULTS, {foot: 'https://doi.org/10.1016/S0140-6736(18)30183-5'}), 'adults by doiPage'],
    ['the title only, in capitals', 'main.pdf', page(ASPIRIN.toUpperCase()), 'aspirin by titlePage'],
    ['one title in two reports: the DOI says which', 'a.pdf', page(ZINC, {foot: 'doi:10.1093/ajcn/nqaa012'}), 'zinc1 by doiPage'],
    ['a report that is itself a protocol', 'a.pdf', page(REPORTS[8].title, {over: 'STUDY PROTOCOL', foot: 'DOI 10.1186/s13063-016-1234-5'}), 'protocol by doiPage'],
  ])('%s', async (_what, name, texts, expected) => {
    expect(await proposed(name, texts)).toBe(expected);
  });

  it('the DOI that the PDF holds as its own', async () => {
    expect(await proposed('a.pdf', SCAN, {Subject: 'N Engl J Med. doi:10.1056/NEJMoa1705716.'})).toBe('steroids by doiStored');
  });

  it('a small 2, a footnote mark and a second part in smaller letters', async () => {
    const texts: PdfText[] = [
      {text: 'Permissive hypercapnia and CO', at: [50, 700], size: 18},
      {text: '2', at: [301, 696], size: 10},
      {text: 'removal in acute', at: [312, 700], size: 18},
      {text: 'respiratory distress', at: [50, 678], size: 14},
      {text: '*', at: [176, 683], size: 8},
      ...BODY,
    ];
    expect(await proposed('a.pdf', texts)).toBe('co2 by titlePage');
  });

  it('a title beside a column of text', async () => {
    const column = BODY.map((line, at): PdfText => ({...line, text: 'We enrolled consecutive adults', at: [330, 700 - 12 * at]}));
    const title = ['Aspirin for primary', 'prevention of cardio-', 'vascular events in people', 'with diabetes mellitus'];
    const texts = title.map((text, line): PdfText => ({text, at: [50, 700 - 19 * line], size: 16}));
    expect(await proposed('a.pdf', [...texts, ...column])).toBe('aspirin by titlePage');
  });

  it('Greek letters, tags and the sign for "and" in the title of the report', () => {
    const title = 'Interferon beta-1a for severe influenza in adults in vitro and in clinics';
    expect(matchReport(`${title}.pdf`, {blocks: []}, REPORTS)).toEqual({kind: 'matched', articleId: 'interferon', why: 'titleName'});
  });

  it('two that fit are both given', async () => {
    expect(await proposed(`${ZINC}.pdf`, SCAN)).toEqual(['zinc1', 'zinc2']);
    expect(await proposed('Barros 2018 Effect of early goal-directed therapy on mortality in.pdf', SCAN)).toEqual(['adults', 'children']);
  });
});

describe('no report is proposed', () => {
  const cited = 'https://doi.org/10.1016/S0140-6736(18)30183-5';
  it.each<[string, string, PdfText[]]>([
    ['a similar title', 'a.pdf', page(ADULTS.replace('adults', 'elderly patients'))],
    ['a similar title, and the DOI of the report it cites', 'a.pdf', page(ADULTS.replace('adults', 'elderly patients'), {foot: cited})],
    ['the title goes on', 'a.pdf', page(`${ASPIRIN}: a secondary analysis`)],
    ['another part of a series', 'a.pdf', page('Transfusion thresholds after surgery. Part 3: vascular procedures')],
    ['a DOI and a title in the reference list', 'a.pdf', page('Resuscitation strategies reconsidered: a narrative review', {foot: `1 Barros A. ${ADULTS}. ${cited}`})],
    ['an erratum with the title of the paper', 'a.pdf', page(ADULTS, {over: 'Author Correction', foot: cited})],
    ['a reply under the title of the paper', 'a.pdf', page(ASPIRIN, {over: "Authors' reply"})],
    ['the plan of the trial under its title', 'a.pdf', page(ASPIRIN, {over: 'Statistical Analysis Plan, version 2.0'})],
    ['a discussion under the title of the paper', 'a.pdf', page(ASPIRIN, {over: 'Discussion'})],
    ['the record of the trial in a registry', 'a.pdf', page(ASPIRIN, {over: 'ClinicalTrials.gov'})],
    ['a poster', 'a.pdf', page(ASPIRIN, {over: 'Poster P-123, Annual Meeting 2016'})],
    ['the same title with another DOI: an abstract, a preprint', 'a.pdf', page(ADULTS, {foot: 'doi:10.1101/2020.05.01.20087654'})],
    ['a supplement by its name', 'journal.pone.0123456.s001.pdf', SCAN],
    ['an appendix by its name', 'nejmoa1705716_appendix.pdf', SCAN],
    ['another file of the paper by its name', 'nejmoa1705716_disclosures.pdf', SCAN],
    ['a later version of the same review', '14651858.CD001234.pub3.pdf', SCAN],
    ['the same title, another year', `Khan 2002 ${ASPIRIN}.pdf`, SCAN],
    ['a name that goes on after the title', `${ASPIRIN} a survey.pdf`, SCAN],
    ['a date', '20200131.pdf', SCAN],
    ['author and year alone', 'Barros 2018.pdf', SCAN],
    ['a title of one word', 'Editorial.pdf', page('Editorial')],
    ['by title, a report that has its PDF', 'a.pdf', page(REPORTS.at(-1)!.title)],
  ])('%s', async (_what, name, texts) => {
    expect(await proposed(name, texts)).toBeNull();
  });

  it('a page with the titles of several papers', async () => {
    const titles = [ASPIRIN, 'Lactate clearance and outcome in burns', 'Point of care ultrasound in rural clinics'];
    const texts = titles.map((text, at): PdfText => ({text, at: [20, 720 - 100 * at], size: 13}));
    expect(await proposed('a.pdf', [...texts, ...BODY])).toBeNull();
  });

  it('a file that cannot be read says nothing, but its name does', async () => {
    const broken = new File(['not a PDF'], '30183501.pdf');
    expect(await readFirstPage(broken)).toEqual({blocks: [], problem: 'notPdf'});
  });
});
