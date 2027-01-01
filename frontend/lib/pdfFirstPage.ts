/**
 * What a PDF says of itself, read in the browser and kept there: the DOI and PMID of its metadata, and the text of
 * its first page as blocks, each with the size of its letters, so that a title can be told from the rest.
 */
import {PDF_WORKER_SRC} from '@/lib/pdf-worker';
import {pdfProblemOf, type PdfProblem} from '@/lib/pdfProblem';

/** Lines of one letter size that stand under each other: a title, a paragraph, a label. */
export interface PageBlock {
  /** Without what is much smaller than its line: the marks after a title, but also the 2 of CO2. */
  text: string;
  /** With that too. */
  whole: string;
  lines: string[];
  size: number;
  /** Of its first line, from 0 at the top of the page to 1. */
  top: number;
}

export interface FirstPage {
  doi?: string;
  pmid?: string;
  /** From the top down; empty for a scan. */
  blocks: PageBlock[];
  /** The file itself cannot be opened. */
  problem?: PdfProblem;
}

/** One run of text as PDF.js gives it. */
interface PageRun {
  str: string;
  /** The last two are where it starts, from the bottom left of the page. */
  transform: number[];
  width: number;
}

const DOI = /\b(10\.\d{4,9}\/[^\s"<>]+)/i;
const PMID = /\bPMID\s*[:#]?\s*(\d{1,9})\b/i;
/** A run this much smaller than its line is a mark, or an index. */
const SMALL = 0.8;

interface Piece {
  text: string;
  size: number;
  from: number;
  to: number;
  y: number;
}

interface Segment {
  text: string;
  whole: string;
  size: number;
  from: number;
  to: number;
  y: number;
}

const joined = (pieces: Piece[]): string =>
  pieces.reduce((text, piece, index) => {
    const before = pieces[index - 1];
    const isApart = before !== undefined && piece.from - before.to > 0.15 * piece.size;
    return `${text}${isApart ? ' ' : ''}${piece.text}`;
  }, '');

function segmentOf(pieces: Piece[]): Segment {
  const size = Math.max(...pieces.map((piece) => piece.size));
  const large = pieces.filter((piece) => piece.size >= SMALL * size);
  return {
    text: joined(large),
    whole: joined(pieces),
    size,
    from: pieces[0].from,
    to: Math.max(...pieces.map((piece) => piece.to)),
    y: large[0].y,
  };
}

/** The lines of the page, those of two columns apart. */
function segmentsOf(runs: readonly PageRun[]): Segment[] {
  const pieces = runs.flatMap(({str, transform: [a, b, , , x, y], width}): Piece[] => {
    const size = Math.hypot(a, b);
    // What stands on its side is the edge of the page, not its text.
    if (str.trim() === '' || size === 0 || Math.abs(b) > 0.1 * size) return [];
    return [{text: str, size, from: x, to: x + width, y}];
  });
  const lines: Piece[][] = [];
  // The large first, so that a mark finds its line.
  for (const piece of [...pieces].sort((one, other) => other.size - one.size)) {
    const line = lines.find(([first]) => Math.abs(first.y - piece.y) < (piece.size < SMALL * first.size ? 0.6 : 0.3) * first.size);
    if (line) line.push(piece);
    else lines.push([piece]);
  }
  return lines
    .flatMap((line) => {
      const parts: Piece[][] = [];
      for (const piece of line.sort((one, other) => one.from - other.from)) {
        const part = parts.at(-1);
        const end = part && Math.max(...part.map((one) => one.to));
        if (part && end !== undefined && piece.from - end <= 1.5 * piece.size) part.push(piece);
        else parts.push([piece]);
      }
      return parts.map(segmentOf);
    })
    .sort((one, other) => other.y - one.y || one.from - other.from);
}

function blocksOf(runs: readonly PageRun[], height: number): PageBlock[] {
  const blocks: Segment[][] = [];
  for (const segment of segmentsOf(runs)) {
    const block = [...blocks].reverse().find((lines) => {
      const last = lines.at(-1)!;
      return (
        Math.abs(last.size - segment.size) <= 0.06 * last.size &&
        last.y - segment.y <= 2 * last.size &&
        last.y > segment.y &&
        segment.from < last.to &&
        last.from < segment.to
      );
    });
    if (block) block.push(segment);
    else blocks.push([segment]);
  }
  return blocks.map((lines) => ({
    text: lines.map((line) => line.text).join('\n'),
    whole: lines.map((line) => line.whole).join('\n'),
    lines: lines.map((line) => line.whole.trim()),
    size: lines[0].size,
    top: 1 - lines[0].y / height,
  }));
}

/** A file that cannot be read says nothing of its article, and why only when the file is to blame. */
export async function readFirstPage(file: File): Promise<FirstPage> {
  try {
    const pdfjs = await import('pdfjs-dist');
    pdfjs.GlobalWorkerOptions.workerSrc = PDF_WORKER_SRC;
    const task = pdfjs.getDocument({data: new Uint8Array(await file.arrayBuffer())});
    const document = await task.promise;
    const {info, metadata} = await document.getMetadata();
    const fields = [
      ...Object.values(info as Record<string, unknown>),
      ...['prism:doi', 'dc:identifier', 'prism:url'].map((key) => metadata?.get(key)),
    ]
      .filter((value) => typeof value === 'string')
      .join('\n');
    const page = await document.getPage(1);
    const {items} = await page.getTextContent();
    const [, bottom, , top] = page.view;
    const runs = items.flatMap((item) =>
      'str' in item
        ? [{str: item.str, width: item.width, transform: item.transform.map((n: number, at: number) => (at === 5 ? n - bottom : n))}]
        : [],
    );
    void task.destroy();
    const doi = DOI.exec(fields)?.[1]?.replace(/[.,;)\]]+$/, '');
    const pmid = PMID.exec(fields)?.[1];
    return {...(doi && {doi}), ...(pmid && {pmid}), blocks: blocksOf(runs, top - bottom)};
  } catch (error) {
    const problem = pdfProblemOf(error);
    return {blocks: [], ...(problem && {problem})};
  }
}
