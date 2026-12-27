/**
 * What stands over a full text about its MAIN file: that its text could not be read, with Try again
 * for who may (`canRetry`), and, where the outcome is Not retrieved, that the PDF does not change it.
 * Nothing without a PDF, or while the files read loads or fails. The raw parse error is never
 * printed: it is a server string, not copy.
 */
import {Button} from '@/components/ui/button';
import {useArticleFilesQuery} from '@/hooks/extraction/useArticleFilesQuery';
import {useReparseArticleFile} from '@/hooks/extraction/useReparseArticleFile';
import {t} from '@/lib/copy';

interface FullTextFileNoticeProps {
  articleId: string;
  canRetry: boolean;
  notRetrieved: boolean;
}

export function FullTextFileNotice({articleId, canRetry, notRetrieved}: FullTextFileNoticeProps) {
  const files = useArticleFilesQuery(articleId);
  const reparse = useReparseArticleFile(articleId);
  const main = files.data?.find((file) => file.fileRole === 'MAIN') ?? null;
  const parseFailed = main?.extractionStatus === 'parse_failed';
  return (
    <>
      {parseFailed && (
        <div
          role="status"
          className="flex items-center gap-2 text-[13px] text-foreground"
        >
          <span>{t('screening', 'parseFailedNotice')}</span>
          {canRetry && main && (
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
    </>
  );
}
