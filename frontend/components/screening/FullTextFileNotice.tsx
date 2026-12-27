/**
 * What the full-text record header says about the report's MAIN file: nothing
 * while the files read loads or fails (the document body owns those states, and
 * a failed read must never read as "no PDF"), "no PDF yet" with Attach, "attached
 * but its text could not be read" with Try again, and, for a report whose
 * outcome is Not retrieved, a note that its PDF does not change that outcome. Attach and Retry follow `canAttach`. The raw parse error is never
 * printed: it is a server string, not copy.
 */
import {useState} from 'react';

import {ArticleFileUploadDialogNew} from '@/components/articles/ArticleFileUploadDialogNew';
import {Button} from '@/components/ui/button';
import {useArticleFilesQuery} from '@/hooks/extraction/useArticleFilesQuery';
import {useReparseArticleFile} from '@/hooks/extraction/useReparseArticleFile';
import {t} from '@/lib/copy';

export interface FullTextFileNoticeProps {
  projectId: string;
  articleId: string;
  canAttach: boolean;
  /** Render the missing-PDF block (false when the PDF pane already shows its own empty state). */
  showMissing: boolean;
  notRetrieved: boolean;
}

export function FullTextFileNotice({projectId, articleId, canAttach, showMissing, notRetrieved}: FullTextFileNoticeProps) {
  const files = useArticleFilesQuery(articleId);
  const reparse = useReparseArticleFile(articleId);
  const [uploadOpen, setUploadOpen] = useState(false);
  const main = files.data?.find((file) => file.fileRole === 'MAIN') ?? null;
  const missing = files.data !== undefined && main === null;
  const parseFailed = main?.extractionStatus === 'parse_failed';
  return (
    <>
      {missing && showMissing && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 rounded-md border border-border/40 bg-muted/30 px-3 py-2 text-[12px] text-muted-foreground"
        >
          <span>{t('screening', 'pdfMissingNotice')}</span>
          {canAttach && (
            <Button size="sm" variant="outline" onClick={() => setUploadOpen(true)}>
              {t('screening', 'attachPdf')}
            </Button>
          )}
        </div>
      )}
      {parseFailed && (
        <div
          role="status"
          className="flex items-center gap-2 text-[13px] text-foreground"
        >
          <span>{t('screening', 'parseFailedNotice')}</span>
          {canAttach && main && (
            <Button
              size="xs"
              variant="outline"
              className="shrink-0"
              disabled={reparse.isPending}
              aria-busy={reparse.isPending || undefined}
              onClick={() => reparse.mutate(main.id)}
            >
              {t('screening', 'retryParse')}
            </Button>
          )}
        </div>
      )}
      {notRetrieved && main !== null && (
        <p role="status" className="text-[12px] text-muted-foreground">
          {t('screening', 'notRetrievedAttached')}
        </p>
      )}
      {canAttach && (
        <ArticleFileUploadDialogNew
          open={uploadOpen}
          onOpenChange={setUploadOpen}
          articleId={articleId}
          projectId={projectId}
          onFileUploaded={() => setUploadOpen(false)}
        />
      )}
    </>
  );
}
