/** The two reports side by side: title, authors, year, DOI and PMID. */
import {render, screen, within} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {ReportCompareTable} from '@/components/articles/ReportCompareTable';

const THIS = {id: 'a1', title: 'ACME full paper', authors: ['Smith J', 'Doe A'], year: 2024, doi: '10.1/acme', pmid: '111'};
const OTHER = {id: 'a2', title: 'ACME conference abstract', authors: ['Smith J'], year: 2023, doi: null, pmid: '222'};

describe('ReportCompareTable', () => {
  it('labels the table and the two columns', () => {
    render(<ReportCompareTable current={THIS} selected={OTHER} />);
    const table = screen.getByRole('table', {name: 'Compare the two reports'});
    expect(within(table).getByRole('columnheader', {name: 'This report'})).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', {name: 'Selected report'})).toBeInTheDocument();
  });

  it('puts each identifier of both reports on one row', () => {
    render(<ReportCompareTable current={THIS} selected={OTHER} />);
    expect(screen.getByRole('row', {name: 'Title ACME full paper ACME conference abstract'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'Authors Smith J; Doe A Smith J'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'Year 2024 2023'})).toBeInTheDocument();
    expect(screen.getByRole('row', {name: 'PMID 111 222'})).toBeInTheDocument();
  });

  it('has a screen-reader header for the field column', () => {
    render(<ReportCompareTable current={THIS} selected={OTHER} />);
    const header = within(screen.getByRole('table')).getByRole('columnheader', {name: 'Field'});
    expect(header).toHaveClass('sr-only');
  });

  it('says authors are not available when the current report is not loaded, not that it has none', () => {
    render(<ReportCompareTable current={{...THIS, authors: null}} selected={OTHER} />);
    expect(screen.getByRole('row', {name: 'Authors Not available Smith J'})).toBeInTheDocument();
  });

  it('shows a dash for an identifier a report does not have', () => {
    render(<ReportCompareTable current={THIS} selected={OTHER} />);
    expect(screen.getByRole('row', {name: 'DOI 10.1/acme —'})).toBeInTheDocument();
  });
});
