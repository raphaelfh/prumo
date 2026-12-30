/**
 * What a full-text record has beside its text, for the queue and for a record opened by its address:
 * whether there is a PDF, the person's own answer of title/abstract or that the AI kept it alone, and Add PDF with its dialog.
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

interface Upload {
  id: number;
  articleId: string;
  isOpen: boolean;
  isAdded: boolean;
}

export function useFullText({projectId, isFullText, articleId, rows, canAdd, headingRef}: FullTextOptions) {
  const files = useArticleFilesQuery(isFullText ? articleId : null);
  const isOpenRow = (row: {article_id: string}) => row.article_id === articleId;
  const row = rows?.find(isOpenRow);
  const hasPdf = hasMainPdf(files.data, row ?? {has_pdf: false});
  const titles = useScreeningRecords(projectId, 'title_abstract', true);
  const mine = (titles.data?.rows.find(isOpenRow)?.my_decision ?? null) as Answer | null;
  const titleAnswer: Answer | 'ai' | null = row?.ta_outcome_kind === 'ai' ? 'ai' : mine;

  // Its own article: another record may open under the dialog. Each opening has a dialog of its own,
  // `id`: files and news of an earlier one are never those of the next record.
  const [upload, setUpload] = useState<Upload | null>(null);
  const change = (id: number, to: Partial<Upload>) => setUpload((now) => (now?.id === id ? {...now, ...to} : now));
  const addPdfRef = useRef<HTMLButtonElement>(null);

  return {
    hasPdf,
    titleAnswer,
    /** Left out where there is nothing to add, or for who may not. */
    onAddPdf:
      isFullText && !hasPdf && articleId && canAdd
        ? () => setUpload((before) => ({id: (before?.id ?? 0) + 1, articleId, isOpen: true, isAdded: false}))
        : undefined,
    /** For the Add PDF button: it gets the focus back when the upload is closed without a file. */
    addPdfRef,
    dialog: upload && (
      <ArticleFileUploadDialogNew
        key={upload.id}
        open={upload.isOpen}
        onOpenChange={(isOpen) => change(upload.id, {isOpen})}
        articleId={upload.articleId}
        projectId={projectId}
        onFileUploaded={() => change(upload.id, {isOpen: false, isAdded: true})}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const back = upload.isAdded ? null : addPdfRef.current;
          (back ?? headingRef.current)?.focus();
        }}
      />
    ),
  };
}
