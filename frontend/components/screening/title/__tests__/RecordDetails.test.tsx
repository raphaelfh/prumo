import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {assignmentFor, row} from '@/components/screening/__tests__/screeningWorkspace.fixtures';
import {RecordDetails} from '../RecordDetails';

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
    expect(screen.getByRole('link', {name: '10.1/x'})).toHaveAttribute('href', 'https://doi.org/10.1/x');
  });

  it('a record with none of it has no details', () => {
    const {container} = render(<RecordDetails article={NOTHING} />);
    expect(container).toBeEmptyDOMElement();
  });
});
