/**
 * Setup, a view of the right panel: who decides; the AI match while it is on, with the order it gives under AI first,
 * and its random check, which while it is open locks who decides and hides the rest of the AI and the sorting;
 * what the AI decided alone, which a manager can take back; the switch of a person's own sorting, for whoever can review, but under AI first; the way to the key terms, where
 * the page has them; and for a manager the way to the protocol's criteria. It says when the usual reasons stand in
 * for exclusion criteria.
 */
import {Button} from '@/components/ui/button';
import {useAiOrder} from '@/hooks/screening/useScreeningAi';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {count, orderLine} from '@/lib/screening/aiView';
import {hasFullTextStep, isAiFirst, isAiMatchOn, isCheckOpen} from '@/lib/screening/home';
import type {ScreeningConfigRead} from '@/services/screeningService';

import {AiMatch} from '../ai/AiMatch';
import {CriteriaLink} from '../ai/OfferProblem';
import {RandomCheck} from '../ai/RandomCheck';
import {TakeBack} from '../ai/TakeBack';
import {WhoDecides, WhoDecidesRead} from '../WhoDecides';
import {useSetupPlace} from './setupPlace';
import {SortingSwitch} from './SortingSwitch';

export interface SetupTerms {
  /** Those this person sees; undefined until they are read. */
  count: number | undefined;
  onOpen: () => void;
}

interface SetupViewProps {
  projectId: string;
  config: ScreeningConfigRead;
  /** Left out where the page has no Key terms view. */
  terms?: SetupTerms;
}

export function SetupView({projectId, config, terms}: SetupViewProps) {
  const usual = hasFullTextStep(config) && config.exclusion_reasons.length === 0 && (
    <p className="text-[13px] text-muted-foreground">{t('screeningHome', 'usualReasons')}</p>
  );
  const checking = isCheckOpen(config);
  return (
    <div className="flex flex-col gap-4 p-3">
      <div>
        {config.can_manage && !checking ? <WhoDecides projectId={projectId} config={config} /> : <WhoDecidesRead projectId={projectId} config={config} />}
      </div>
      {!config.can_manage && usual}
      {isAiMatchOn(config) && <AiMatch projectId={projectId} config={config} />}
      <RandomCheck projectId={projectId} config={config} />
      <TakeBack projectId={projectId} config={config} />
      {/* Nobody reads by their own sorting while records come by AI match. What it holds stays. */}
      {config.can_review && !checking && (isAiFirst(config) ? <OrderByMatch projectId={projectId} /> : <SortingSwitch projectId={projectId} />)}
      {terms && <KeyTerms terms={terms} />}
      {config.can_manage && (
        <div className="flex flex-col items-start gap-1 border-t border-border/40 pt-3 text-[13px]">
          {usual}
          <CriteriaLink />
        </div>
      )}
    </div>
  );
}

function OrderByMatch({projectId}: {projectId: string}) {
  const {isOpen} = useSetupPlace();
  const order = useAiOrder(projectId, isOpen);
  return (
    <div className="flex flex-wrap items-center gap-2 text-[13px] text-foreground">
      <p>{orderLine(order.data, order.isMissing)}</p>
      {order.isMissing && (
        <Button type="button" variant="outline" size="xs" onClick={() => void order.refetch()}>
          {t('screeningHome', 'retry')}
        </Button>
      )}
    </div>
  );
}

function KeyTerms({terms: {count: n, onOpen}}: {terms: SetupTerms}) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/40 pt-3 text-[13px]">
      <Button type="button" variant="outline" size="sm" onClick={onOpen}>
        {t('keyTerms', 'view')}
      </Button>
      {n !== undefined && (
        <p className="text-muted-foreground">
          {n === 0 ? t('screeningHome', 'termsNone') : fill(t('screeningHome', 'termsInUse'), {n: count(n)})}
        </p>
      )}
    </div>
  );
}
