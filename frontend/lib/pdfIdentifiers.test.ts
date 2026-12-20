import {beforeEach, describe, expect, it, vi} from 'vitest';

const getDocument = vi.fn();
vi.mock('pdfjs-dist', () => ({GlobalWorkerOptions: {}, getDocument: (...args: unknown[]) => getDocument(...args)}));
vi.mock('@/lib/pdf-worker', () => ({PDF_WORKER_SRC: 'worker.js'}));

import {readPdfIdentifiers} from './pdfIdentifiers';

const file = () => new File([new Uint8Array([37, 80, 68, 70])], 'x.pdf', {type: 'application/pdf'});
function document_(info: Record<string, unknown>, xmp: Record<string, string> = {}) {
  getDocument.mockReturnValue({
    promise: Promise.resolve({getMetadata: async () => ({info, metadata: {get: (key: string) => xmp[key] ?? null}})}),
    destroy: vi.fn(),
  });
}

describe('readPdfIdentifiers', () => {
  beforeEach(() => {
    getDocument.mockReset();
  });

  it('reads a DOI from the info dictionary and trims trailing punctuation', async () => {
    document_({Subject: 'J Crit Care. doi:10.1016/j.jcrc.2020.01.002.'});
    expect(await readPdfIdentifiers(file())).toEqual({doi: '10.1016/j.jcrc.2020.01.002'});
  });

  it('reads the DOI and PMID from XMP', async () => {
    document_({}, {'prism:doi': '10.1234/abc', 'dc:identifier': 'PMID: 31415926'});
    expect(await readPdfIdentifiers(file())).toEqual({doi: '10.1234/abc', pmid: '31415926'});
  });

  it('answers an empty object when the metadata names no identifier', async () => {
    document_({Title: 'A scanned report'});
    expect(await readPdfIdentifiers(file())).toEqual({});
  });

  it('never opens a page: only the metadata is read', async () => {
    const getPage = vi.fn();
    getDocument.mockReturnValue({
      promise: Promise.resolve({getPage, getMetadata: async () => ({info: {}, metadata: null})}),
      destroy: vi.fn(),
    });
    expect(await readPdfIdentifiers(file())).toEqual({});
    expect(getPage).not.toHaveBeenCalled();
  });

  it('answers nothing, never throws, when the file cannot be read', async () => {
    getDocument.mockImplementation(() => {
      throw new Error('bad pdf');
    });
    expect(await readPdfIdentifiers(file())).toEqual({});
  });
});
