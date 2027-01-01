/** Opens a stored file of an article in a new tab, or saves it on the person's computer. */
import {toast} from 'sonner';

import {t} from '@/lib/copy';
import {triggerDownload} from '@/lib/download';
import {downloadFileBlob} from '@/services/articlesService';

export interface StoredFile {
  storageKey: string;
  name: string | null | undefined;
}

export function useOpenArticleFile() {
  const view = async ({storageKey}: StoredFile) => {
    const result = await downloadFileBlob(storageKey);
    if (!result.ok) {
      toast.error(t('articles', 'errorViewPdf'));
      return;
    }
    const url = URL.createObjectURL(new Blob([result.data], {type: 'application/pdf'}));
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };
  const download = async ({storageKey, name}: StoredFile) => {
    const result = await downloadFileBlob(storageKey);
    if (!result.ok) {
      toast.error(t('articles', 'errorDownloadFile'));
      return;
    }
    triggerDownload(result.data, name || 'document.pdf');
  };
  return {view, download};
}
