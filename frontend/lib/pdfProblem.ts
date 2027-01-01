/** What is wrong with a file itself, so that no new try opens it. */
import {t} from '@/lib/copy';

export type PdfProblem = 'notPdf' | 'locked';

const BY_NAME: Record<string, PdfProblem> = {
  InvalidPDFException: 'notPdf',
  PasswordException: 'locked',
};

/** Of what PDF.js threw; null when the file may be good (the network, the storage, the worker). */
export function pdfProblemOf(error: unknown): PdfProblem | null {
  const {name} = Object(error) as {name?: string};
  return (name && BY_NAME[name]) || null;
}

export const pdfProblemText = (problem: PdfProblem): string => t('pdf', problem);
