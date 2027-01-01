import {createRequire} from 'node:module';

import {describe, expect, it, vi} from 'vitest';

// The modern build needs a browser.
import * as legacyPdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
vi.mock('pdfjs-dist', () => legacyPdfjs);
vi.mock('@/lib/pdf-worker', () => ({
  PDF_WORKER_SRC: createRequire(import.meta.url).resolve('pdfjs-dist/legacy/build/pdf.worker.mjs'),
}));

import {pdfFile} from '@/test/helpers/pdf';

import {readFirstPage} from './pdfFirstPage';
import {pdfProblemOf} from './pdfProblem';

describe('what a file is, by opening it', () => {
  it('a PDF has no problem', async () => {
    const page = await readFirstPage(pdfFile('good.pdf', [{text: 'A title', at: [50, 700], size: 18}]));
    expect(page.problem).toBeUndefined();
    expect(page.blocks[0].text).toBe('A title');
  });

  it.each([
    ['text', 'not a real pdf\n'],
    ['the sign-in page of a publisher', '<!doctype html><html><body>Sign in</body></html>'],
    ['nothing', ''],
  ])('%s named .pdf is no PDF', async (_what, content) => {
    const page = await readFirstPage(new File([content], 'fake.pdf', {type: 'application/pdf'}));
    expect(page).toEqual({blocks: [], problem: 'notPdf'});
  });

  it('only the file is to blame for these, not the network', () => {
    expect(pdfProblemOf(Object.assign(new Error(), {name: 'PasswordException'}))).toBe('locked');
    expect(pdfProblemOf(Object.assign(new Error(), {name: 'ResponseException'}))).toBeNull();
    expect(pdfProblemOf(undefined)).toBeNull();
  });
});
