/**
 * Setup, a view of the right panel: who decides, and for a manager the way to the protocol's
 * criteria and to the AI calibration. Whoever can review has the switch of their own sorting. It says when the usual reasons stand in for exclusion criteria.
 */
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {COARSE_HIT} from '@/components/ui/touch';
import {t} from '@/lib/copy';
import {hasFullTextStep, whoDecides} from '@/lib/screening/home';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {WhoDecides, WhoDecidesRead} from '../WhoDecides';
import {SortingSwitch} from './SortingSwitch';

export function SetupView({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const usual = hasFullTextStep(config) && config.exclusion_reasons.length === 0 && (
    <p className="text-[13px] text-muted-foreground">{t('screeningHome', 'usualReasons')}</p>
  );
  return (
    <div className="flex flex-col gap-4 p-3">
      <div>
        {config.can_manage ? <WhoDecides projectId={projectId} /> : <WhoDecidesRead config={config} />}
      </div>
      {!config.can_manage && usual}
      {config.can_review && <SortingSwitch projectId={projectId} />}
      {config.can_manage && (
        <div className="flex flex-col items-start gap-1 border-t border-border/40 pt-3 text-[13px]">
          {usual}
          <Link
            to={{search: '?tab=protocol&section=eligibility'}}
            className={`relative inline-block text-foreground underline ${COARSE_HIT}`}
          >
            {t('screeningHome', 'criteriaLink')}
          </Link>
        </div>
      )}
      {/* The server refuses a calibration run before a choice is stored. */}
      {config.can_manage && whoDecides(config).title_abstract !== null && (
        <div className="border-t border-border/40 pt-3">
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link to={{search: '?tab=screening&screeningTab=calibration'}}>{t('screeningHome', 'calibrationLink')}</Link>
          </Button>
        </div>
      )}
    </div>
  );
}
