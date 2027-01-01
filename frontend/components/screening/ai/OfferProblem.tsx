/** Why there is no offer to agree to, and the way on. */

import {EngineWayOn} from '@/components/ai/EngineProblem';
import {EligibilityLink} from '@/components/protocol/EligibilityLink';
import {Button} from '@/components/ui/button';
import {COARSE_HIT} from '@/components/ui/touch';
import {ApiError} from '@/integrations/api/client';
import {engineProblemOfCode} from '@/lib/ai/engineProblem';
import {t} from '@/lib/copy';
import {screeningErrorMessage} from '@/lib/screening/errors';

/** The look of a way on, under a reason. */
export const LINK = `relative inline-block text-foreground underline ${COARSE_HIT}`;

/** To the protocol, where the criteria are. */
export function CriteriaLink() {
  return (
    <EligibilityLink className={LINK}>
      {t('screeningHome', 'criteriaLink')}
    </EligibilityLink>
  );
}

interface OfferProblemProps {
  projectId: string;
  error: Error;
  /** The reason is already said beside it: only the way on is left to give. */
  isSaid?: boolean;
  onRetry: () => void;
}

export function OfferProblem({projectId, error, isSaid = false, onRetry}: OfferProblemProps) {
  const code = error instanceof ApiError ? error.code : null;
  const problem = engineProblemOfCode(code);
  let way = null;
  if (code === 'SCREENING_AI_NO_PROTOCOL') way = <CriteriaLink />;
  else if (problem) way = <EngineWayOn problem={problem} projectId={projectId} onChanged={onRetry} />;
  return (
    <div className="flex flex-col items-start gap-2 text-[13px]">
      {!(isSaid && way) && <p className="text-foreground">{screeningErrorMessage(error)}</p>}
      {way ?? (
        <Button type="button" variant="outline" size="xs" onClick={onRetry}>
          {t('screeningHome', 'retry')}
        </Button>
      )}
    </div>
  );
}
