import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {assignmentFor, row} from '@/components/screening/__tests__/screeningWorkspace.fixtures';
import {RecordAbstract, RecordDetails} from '../RecordDetails';

const {article} = assignmentFor(row());
const NOTHING = {
  ...article,
  authors: null,
  journal_title: null,
  publication_year: null,
  article_type: null,
  language: null,
  pmid: null,
  doi: null,
  mesh_terms: [],
  keywords: null,
};
const names = (many: number) => Array.from({length: many}, (_, n) => `A${n + 1}`);

describe('RecordDetails', () => {
  it.each([
    [7, 'A1, A2, A3, A4, A5, A6, A7'],
    [40, 'A1, A2, A3, A4, A5, A6 and 34 more'],
  ])('%s authors', (many, text) => {
    render(<RecordDetails article={{...NOTHING, authors: names(many)}} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('links the identifiers and leaves out what is not there', () => {
    render(<RecordDetails article={{...NOTHING, pmid: '123', doi: '10.1/x', language: 'eng'}} />);
    expect(screen.getAllByRole('term').map((term) => term.textContent)).toEqual(['PMID', 'DOI']);
    const pmid = screen.getByRole('link', {name: '123'});
    const doi = screen.getByRole('link', {name: '10.1/x'});
    expect(pmid).toHaveAttribute('href', 'https://pubmed.ncbi.nlm.nih.gov/123/');
    expect(doi).toHaveAttribute('href', 'https://doi.org/10.1/x');
    for (const link of [pmid, doi]) {
      expect(link).toHaveAttribute('target', '_blank');
      expect(link.getAttribute('rel')).toContain('noopener');
    }
  });

  it('names the type, a language that is not English, MeSH and keywords', () => {
    const {container} = render(
      <RecordDetails
        article={{
          ...NOTHING,
          article_type: 'Randomized Controlled Trial',
          language: 'spa',
          mesh_terms: ['Sepsis', 'Humans'],
          keywords: ['triage', 'emergency'],
        }}
      />,
    );
    expect([...container.querySelectorAll('dl > div')].map((one) => one.textContent)).toEqual([
      'TypeRandomized Controlled Trial',
      'LanguageSpanish',
      'MeSHSepsis, Humans',
      'Keywordstriage, emergency',
    ]);
  });

  it('a record with none of it has no details', () => {
    const {container} = render(<RecordDetails article={NOTHING} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('RecordAbstract', () => {
  it('has the sections PubMed labelled', () => {
    render(<RecordAbstract article={{...article, abstract: 'BACKGROUND: Sepsis is common.\n\nRESULTS: Mortality fell.'}} />);
    expect(screen.getAllByRole('heading', {level: 3}).map((one) => one.textContent)).toEqual(['BACKGROUND', 'RESULTS']);
    expect(screen.getByText('Mortality fell.')).toBeInTheDocument();
  });

  it('is plain text where prose only looks like a label', () => {
    render(<RecordAbstract article={{...article, abstract: 'Note: x.\n\nMore.'}} />);
    expect(screen.queryByRole('heading')).toBeNull();
    expect(screen.getByText(/Note: x\./)).toBeInTheDocument();
  });

  it('says when there is none', () => {
    render(<RecordAbstract article={{...article, abstract: null}} />);
    expect(screen.getByText('No abstract available')).toBeInTheDocument();
  });
});
