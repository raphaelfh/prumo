/**
 * What a picked file is, when no import can read it, and how to make one that
 * can be read. Both file dialogs show it.
 */
import {t} from '@/lib/copy';
import type {FileFormat, UnreadableFormat} from '@/lib/search/referenceFile';

const NAMED = {
  bibtex: 'fileBibtex',
  endnoteExport: 'fileEndnoteExport',
  endnoteLibrary: 'fileEndnoteLibrary',
  xml: 'fileXml',
  csv: 'fileCsv',
  excel: 'fileExcel',
} as const satisfies Partial<Record<UnreadableFormat, string>>;

function sentences(format: FileFormat): {what: string; how: string | null} {
  switch (format) {
    case 'pdf':
      return {what: t('articles', 'filePdf'), how: t('articles', 'filePdfHow')};
    case 'pubmedText':
      return {what: t('articles', 'filePubmedText'), how: t('articles', 'filePubmedTextHow')};
    // A RIS or PubMed file is here only when no reference was found in it.
    case 'ris':
    case 'pubmed':
    case 'unknown':
      return {what: t('articles', 'fileUnknown'), how: null};
    default:
      return {
        what: t('articles', 'fileIs').replace('{{format}}', t('articles', NAMED[format])),
        how: t('articles', 'fileExportRis'),
      };
  }
}

export function ImportFileProblem({format}: {format: FileFormat}) {
  const {what, how} = sentences(format);
  return (
    <div role="alert" className="space-y-1 text-[13px]">
      <p className="text-destructive">{what}</p>
      {how && <p className="text-foreground">{how}</p>}
    </div>
  );
}
