/**
 * A full text whose PDF nobody has added: what there is to know the record by. In the queue the bar
 * holds Add PDF; in Look again and settling it stands here.
 */
import type {ReactNode, Ref} from 'react';

import {Button} from '@/components/ui/button';
import {refuseHeldEnter} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import type {ScreeningAssignmentRead} from '@/services/screeningService';

import {RecordAbstract, RecordDetails} from '../title/RecordDetails';

export interface AddPdf {
  onAddPdf: () => void;
  /** It gets the focus back when the upload is closed without a file. */
  addPdfRef: Ref<HTMLButtonElement>;
}

interface NoPdfProps extends Partial<AddPdf> {
  article: ScreeningAssignmentRead['article'];
  /** Under the abstract. */
  children?: ReactNode;
}

export function NoPdf({article, onAddPdf, addPdfRef, children}: NoPdfProps) {
  return (
    <div className="grid gap-x-10 gap-y-6 px-4 pb-4 pt-2 min-[50rem]:px-6 min-[50rem]:pb-6 @[50rem]/record:grid-cols-[minmax(0,36rem)_10rem]">
      <div className="flex min-w-0 max-w-[36rem] flex-col gap-4 text-base wrap-anywhere">
        <div className="flex flex-col items-start gap-2">
          <p className="text-foreground">{t('screeningRead', 'noPdf')}</p>
          {onAddPdf && (
            <Button ref={addPdfRef} type="button" variant="outline" onKeyDown={refuseHeldEnter} onClick={onAddPdf}>
              {t('screeningRead', 'addPdf')}
            </Button>
          )}
        </div>
        <RecordAbstract article={article} />
        {children}
      </div>
      <RecordDetails article={article} />
    </div>
  );
}
