/**
 * Setup, a view of the right panel: who decides, the AI match while it is on, and for a manager the way to the protocol's
 * criteria. Whoever can review has the switch of their own sorting, but under AI first. It says when the usual reasons stand in for
 * exclusion criteria.
 */
import {t} from '@/lib/copy';
import {hasFullTextStep, isAiFirst, isAiMatchOn} from '@/lib/screening/home';
import type {ScreeningConfigRead} from '@/services/screeningService';

import {AiMatch} from '../ai/AiMatch';
import {CriteriaLink} from '../ai/OfferProblem';
import {WhoDecides, WhoDecidesRead} from '../WhoDecides';
import {SortingSwitch} from './SortingSwitch';

export function SetupView({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const usual = hasFullTextStep(config) && config.exclusion_reasons.length === 0 && (
    <p className="text-[13px] text-muted-foreground">{t('screeningHome', 'usualReasons')}</p>
  );
  return (
    <div className="flex flex-col gap-4 p-3">
      <div>
        {config.can_manage ? <WhoDecides projectId={projectId} config={config} /> : <WhoDecidesRead config={config} />}
      </div>
      {!config.can_manage && usual}
      {isAiMatchOn(config) && <AiMatch projectId={projectId} config={config} />}
      {/* Nobody reads by it while records come by AI match. What it holds stays. */}
      {config.can_review && !isAiFirst(config) && <SortingSwitch projectId={projectId} />}
      {config.can_manage && (
        <div className="flex flex-col items-start gap-1 border-t border-border/40 pt-3 text-[13px]">
          {usual}
          <CriteriaLink />
        </div>
      )}
    </div>
  );
}
