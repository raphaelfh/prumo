/** What it means that the AI comes first, within reach of each open record. */
import {t} from '@/lib/copy';

import {Fold} from './Fold';

export function AboutFirst() {
  return (
    <div className="px-2 text-[13px]">
      <Fold label={t('screeningAi', 'firstMore')}>
        <p>{t('screeningAi', 'firstAbout')}</p>
      </Fold>
    </div>
  );
}
