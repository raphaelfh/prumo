import {DialogError} from '@/components/ui/dialog';
import {t} from '@/lib/copy';
import type {RefusedFile} from '@/lib/refusedFile';

/** The picked files that are not added, each with why, beside the buttons of the dialog. */
export function RefusedFiles({files}: {files: readonly RefusedFile[]}) {
  if (files.length === 0) return null;
  return (
    <DialogError>
      <p className="font-medium">{t('common', 'filesNotAdded')}</p>
      <ul>
        {files.map(({name, why}, index) => (
          <li key={index}>
            {name}: {why}
          </li>
        ))}
      </ul>
    </DialogError>
  );
}
