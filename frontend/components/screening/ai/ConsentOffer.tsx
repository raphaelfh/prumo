/** What the AI would read, with what, on whose key and how far. The button beside it agrees to exactly this. */
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {offerLines, tokensText} from '@/lib/screening/aiView';
import type {ScreeningAiOffer} from '@/services/screeningAiService';

import {Fold} from './Fold';

export function ConsentOffer({offer}: {offer: ScreeningAiOffer}) {
  return (
    <div className="flex flex-col gap-1 text-[13px] text-foreground">
      {offerLines(offer).map((line) => (
        <p key={line}>{line}</p>
      ))}
      {offer.records > 0 && (
        <Fold label={t('screeningAi', 'costMore')}>
          {fill(t('screeningAi', 'cost'), {in: tokensText(offer.tokens_in), out: tokensText(offer.tokens_out)})}
        </Fold>
      )}
    </div>
  );
}
