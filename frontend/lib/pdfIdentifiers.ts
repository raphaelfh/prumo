import {PDF_WORKER_SRC} from '@/lib/pdf-worker';

export interface PdfIdentifiers {
  doi?: string;
  pmid?: string;
}

const DOI = /\b(10\.\d{4,9}\/[^\s"<>]+)/i;
const PMID = /\bPMID\s*[:#]?\s*(\d{1,9})\b/i;

/**
 * The DOI and PMID a PDF declares in its metadata (info dictionary, XMP).
 * Page text is never read; any failure is `{}`.
 */
export async function readPdfIdentifiers(file: File): Promise<PdfIdentifiers> {
  try {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC;
    const task = pdfjs.getDocument({data: new Uint8Array(await file.arrayBuffer())});
    const doc = await task.promise;
    const {info, metadata} = await doc.getMetadata();
    const fields = [
      ...Object.values((info ?? {}) as Record<string, unknown>).filter((v): v is string => typeof v === 'string'),
      ...['prism:doi', 'dc:identifier', 'prism:url']
        .map((key) => metadata?.get(key))
        .filter((v): v is string => typeof v === 'string'),
    ].join('\n');
    void task.destroy();
    const doi = DOI.exec(fields)?.[1]?.replace(/[.,;)\]]+$/, '');
    const pmid = PMID.exec(fields)?.[1];
    return {...(doi ? {doi} : {}), ...(pmid ? {pmid} : {})};
  } catch {
    return {};
  }
}
