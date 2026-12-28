import {AlertCircle} from 'lucide-react';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';

/** The file did not load. Why is a message of the browser or the storage, so it is not shown. */
export function ErrorState({onRetry}: {onRetry: () => void}) {
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center">
      <AlertCircle className="h-8 w-8 text-destructive" aria-hidden="true" />
      <p className="font-medium">{t('pdf', 'viewerLoadFailed')}</p>
      <Button variant="outline" size="sm" onClick={onRetry}>
        {t('pdf', 'viewerRetry')}
      </Button>
    </div>
  );
}
