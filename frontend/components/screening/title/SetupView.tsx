/**
 * Setup, a view of the right panel: who decides, and for a manager the way to the AI calibration
 * and to the protocol's criteria. It says when the usual reasons stand in for exclusion criteria.
 */
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {hasFullTextStep, whoDecides} from '@/lib/screening/home';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {WhoDecides, WhoDecidesRead} from '../WhoDecides';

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
      {config.can_manage && (
        <div className="flex flex-col items-start border-t border-border/40 pt-3">
          {/* The server refuses a calibration run before a choice is stored. */}
          {whoDecides(config).title_abstract !== null && (
            <Button asChild variant="ghost" size="sm" className="-ml-2">
              <Link to={{search: '?tab=screening&screeningTab=calibration'}}>
                {t('screeningHome', 'calibrationLink')}
              </Link>
            </Button>
          )}
          {usual}
          <Button asChild variant="ghost" size="sm" className="-ml-2">
            <Link to={{search: '?tab=protocol&section=eligibility'}}>{t('screeningHome', 'criteriaLink')}</Link>
          </Button>
        </div>
      )}
    </div>
  );
}
