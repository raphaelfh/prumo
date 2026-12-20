import {describe, expect, it} from 'vitest';

import {missingPdfCount, readPdfFilter, writePdfFilter} from './pdfFilter';

describe('pdf filter param', () => {
  it('reads missing and attached, and nothing else', () => {
    expect(readPdfFilter(new URLSearchParams('pdf=missing'))).toBe('missing');
    expect(readPdfFilter(new URLSearchParams('pdf=attached'))).toBe('attached');
    expect(readPdfFilter(new URLSearchParams('pdf=foo'))).toBeNull();
    expect(readPdfFilter(new URLSearchParams(''))).toBeNull();
  });

  it('writes and clears the param, keeping the others', () => {
    const params = new URLSearchParams('tab=screening&scope=all');
    writePdfFilter(params, 'missing');
    expect(params.toString()).toBe('tab=screening&scope=all&pdf=missing');
    writePdfFilter(params, null);
    expect(params.toString()).toBe('tab=screening&scope=all');
  });

  it('counts every row without a PDF', () => {
    expect(missingPdfCount([{has_pdf: true}, {has_pdf: false}, {has_pdf: false}])).toBe(2);
  });
});
