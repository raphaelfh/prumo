/**
 * Confirm reversing a link. The report stays in the project; the link is kept in the history
 * with who reversed it. The dialog stays open until the write settles, and says when it fails.
 */
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {useReverseReport} from '@/hooks/screening/useStudies';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';

interface Props {
  projectId: string;
  studyId: string;
  articleId: string;
  /** Title of the report whose link is reversed, named in the question. */
  title: string;
  onOpenChange: (open: boolean) => void;
}

export function ReverseLinkDialog({projectId, studyId, articleId, title, onOpenChange}: Props) {
  const reverse = useReverseReport(projectId);
  const name = title || t('studies', 'untitled');

  return (
    <AlertDialog open onOpenChange={(next) => !reverse.isPending && onOpenChange(next)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('studies', 'reverseTitle').replace('{{title}}', name)}</AlertDialogTitle>
          <AlertDialogDescription>{t('studies', 'reverseBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        {reverse.isError && (
          <AlertDialogBody>
            <p role="alert" className="text-[13px] text-destructive">
              {t('studies', 'errorReverse')}
            </p>
          </AlertDialogBody>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={reverse.isPending}>{t('studies', 'cancel')}</AlertDialogCancel>
          <AlertDialogAction
            disabled={reverse.isPending}
            onClick={(event) => {
              event.preventDefault();
              reverse.mutate(
                {studyId, articleId},
                {
                  onSuccess: () => onOpenChange(false),
                  // Already reversed elsewhere: the list refetches, so there is nothing left to confirm.
                  onError: (error) => error instanceof ApiError && error.status === 404 && onOpenChange(false),
                },
              );
            }}
          >
            {reverse.isPending ? t('studies', 'reversing') : t('studies', 'reverseConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
