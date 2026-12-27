/**
 * What a full-text record has beside its text, for the queue and for a record opened by its address:
 * whether there is a PDF, the person's own answer of title/abstract, and Add PDF with its dialog.
 * At title/abstract it reads nothing more.
 */
import {useRef, useState, type RefObject} from 'react';

import {ArticleFileUploadDialogNew} from '@/components/articles/ArticleFileUploadDialogNew';
import {useArticleFilesQuery} from '@/hooks/extraction/useArticleFilesQuery';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {hasMainPdf} from '@/lib/screening/recordMode';
import type {ScreeningRecordRow} from '@/services/screeningService';

import type {Answer} from '../title/AnswerMark';

interface FullTextOptions {
  projectId: string;
  isFullText: boolean;
  articleId: string | undefined;
  /** The full-text rows. */
  rows: ScreeningRecordRow[] | undefined;
  canAdd: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
}

export function useFullText({projectId, isFullText, articleId, rows, canAdd, headingRef}: FullTextOptions) {
  const files = useArticleFilesQuery(isFullText ? articleId : null);
  const isOpenRow = (row: {article_id: string}) => row.article_id === articleId;
  const hasPdf = hasMainPdf(files.data, rows?.find(isOpenRow) ?? {has_pdf: false});
  const titles = useScreeningRecords(projectId, 'title_abstract', true);
  const titleAnswer = (titles.data?.rows.find(isOpenRow)?.my_decision ?? null) as Answer | null;

  // Its own article: another record may open under the dialog.
  const [upload, setUpload] = useState<{articleId: string; isOpen: boolean; isAdded: boolean} | null>(null);
  const addPdfRef = useRef<HTMLButtonElement>(null);

  return {
    hasPdf,
    titleAnswer,
    /** Left out where there is nothing to add, or for who may not. */
    onAddPdf:
      isFullText && !hasPdf && articleId && canAdd
        ? () => setUpload({articleId, isOpen: true, isAdded: false})
        : undefined,
    /** For the Add PDF button: it gets the focus back when the upload is closed without a file. */
    addPdfRef,
    dialog: upload && (
      <ArticleFileUploadDialogNew
        open={upload.isOpen}
        onOpenChange={(isOpen) => setUpload({...upload, isOpen})}
        articleId={upload.articleId}
        projectId={projectId}
        onFileUploaded={() => setUpload({...upload, isOpen: false, isAdded: true})}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const back = upload.isAdded ? null : addPdfRef.current;
          (back ?? headingRef.current)?.focus();
        }}
      />
    ),
  };
}
