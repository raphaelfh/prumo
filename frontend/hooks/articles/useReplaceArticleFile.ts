import {useMutation, useQueryClient} from '@tanstack/react-query';

import {articleKeys} from '@/lib/query-keys';
import {invalidateProjectArticles} from '@/lib/query-keys/articles';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {whyRefused} from '@/lib/refusedFile';
import type {ArticleFileListItem} from '@/services/articleFilesService';
import {replaceArticleFile} from '@/services/articlesService';

/** Another PDF in the place of a stored file. What is no PDF is refused before anything is sent. */
export function useReplaceArticleFile(projectId: string, articleId: string, old: ArticleFileListItem) {
  const queryClient = useQueryClient();
  return useMutation<void, Error, File>({
    mutationFn: async (file) => {
      const why = await whyRefused(file);
      if (why) throw new Error(`${file.name}: ${why}`);
      const result = await replaceArticleFile({projectId, articleId, old, file});
      if (!result.ok) throw result.error;
    },
    // After a failure too: the new file may be in beside the old one.
    onSettled: () => {
      void invalidateScreening(queryClient, projectId);
      void invalidateProjectArticles(queryClient, projectId);
      void queryClient.invalidateQueries({queryKey: articleKeys.files(articleId)});
    },
  });
}
