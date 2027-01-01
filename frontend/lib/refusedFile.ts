import {FILE_FORMATS} from '@/lib/file-constants';
import {validateFile} from '@/lib/file-validation';
import {readFirstPage} from '@/lib/pdfFirstPage';
import {pdfProblemText} from '@/lib/pdfProblem';

/** A picked file that is not added, and why, for the person who picked it. */
export interface RefusedFile {
  name: string;
  why: string;
}

/** Null: it can be added. What says it is a PDF is opened, for a name says nothing of what a file is. */
export async function whyRefused(file: File): Promise<string | null> {
  const {error, detectedFormat} = validateFile(file);
  if (error) return error;
  if (detectedFormat !== FILE_FORMATS.PDF) return null;
  const {problem} = await readFirstPage(file);
  return problem ? pdfProblemText(problem) : null;
}

/** The picked files, apart. One after the other: each is read whole. */
export async function sortPicked(files: File[]): Promise<{valid: File[]; refused: RefusedFile[]}> {
  const valid: File[] = [];
  const refused: RefusedFile[] = [];
  for (const file of files) {
    const why = await whyRefused(file);
    if (why) refused.push({name: file.name, why});
    else valid.push(file);
  }
  return {valid, refused};
}
