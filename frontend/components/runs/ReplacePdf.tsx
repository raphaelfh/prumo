/** Under a stored file that is no PDF: choose the right one, which takes its place. */
import {Loader2} from 'lucide-react';
import {useRef, type ChangeEvent} from 'react';

import {Button} from '@/components/ui/button';
import {useReplaceArticleFile} from '@/hooks/articles/useReplaceArticleFile';
import {t} from '@/lib/copy';
import type {ArticleFileListItem} from '@/services/articleFilesService';

interface ReplacePdfProps {
  projectId: string;
  articleId: string;
  file: ArticleFileListItem;
  /** The button goes with the file: the caller takes the focus. */
  onReplaced?: () => void;
}

export function ReplacePdf({projectId, articleId, file, onReplaced}: ReplacePdfProps) {
  const replace = useReplaceArticleFile(projectId, articleId, file);
  const inputRef = useRef<HTMLInputElement>(null);
  const onPick = (event: ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    event.target.value = '';
    if (picked) replace.mutate(picked, {onSuccess: onReplaced});
  };
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        aria-label={t('pdf', 'replaceFile')}
        className="hidden"
        onChange={onPick}
      />
      <Button
        variant="outline"
        size="sm"
        disabled={replace.isPending}
        aria-busy={replace.isPending || undefined}
        onClick={() => inputRef.current?.click()}
      >
        {replace.isPending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
        {t('pdf', 'replaceFile')}
      </Button>
      {replace.error && <p className="text-[13px] text-destructive wrap-anywhere">{replace.error.message}</p>}
    </>
  );
}
