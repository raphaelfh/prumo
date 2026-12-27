/** A full text whose PDF nobody has added: what there is to know the record by. The bar holds Add PDF. */
import {t} from '@/lib/copy';
import type {ScreeningAssignmentRead} from '@/services/screeningService';

import {RecordAbstract, RecordDetails} from '../title/RecordDetails';

export function NoPdf({article}: {article: ScreeningAssignmentRead['article']}) {
  return (
    <div className="grid gap-x-10 gap-y-6 px-4 pb-4 pt-2 min-[50rem]:px-6 min-[50rem]:pb-6 @[50rem]/record:grid-cols-[minmax(0,36rem)_10rem]">
      <div className="flex min-w-0 max-w-[36rem] flex-col gap-4 text-base wrap-anywhere">
        <p className="text-foreground">{t('screeningRead', 'noPdf')}</p>
        <RecordAbstract article={article} />
      </div>
      <RecordDetails article={article} />
    </div>
  );
}
