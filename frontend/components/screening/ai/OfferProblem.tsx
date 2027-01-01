/** Why there is no offer to agree to, and the way on. */
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {COARSE_HIT} from '@/components/ui/touch';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {screeningErrorMessage} from '@/lib/screening/errors';

/** The look of a way on, under a reason. */
export const LINK = `relative inline-block text-foreground underline ${COARSE_HIT}`;

/** To the protocol, where the criteria are. */
export function CriteriaLink() {
  return (
    <Link to={{search: '?tab=protocol&section=eligibility'}} className={LINK}>
      {t('screeningHome', 'criteriaLink')}
    </Link>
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
  let way = null;
  if (code === 'SCREENING_AI_NO_PROTOCOL') way = <CriteriaLink />;
  else if (code === 'MISSING_API_KEY') {
    way = (
      <Link to="/settings?tab=integrations" className={LINK}>
        {t('protocolStart', 'draftAddKey')}
      </Link>
    );
  } else if (code === 'LLM_ENGINE_RETIRED' || code === 'LLM_ENDPOINT_UNAVAILABLE') {
    way = (
      <Link to={`/projects/${projectId}?tab=settings&section=ai-engine`} className={LINK}>
        {t('screeningAi', 'aiSettings')}
      </Link>
    );
  }
  return (
    <div className="flex flex-col items-start gap-1 text-[13px]">
      {!(isSaid && way) && <p className="text-foreground">{screeningErrorMessage(error)}</p>}
      {way ?? (
        <Button type="button" variant="outline" size="xs" onClick={onRetry}>
          {t('screeningHome', 'retry')}
        </Button>
      )}
    </div>
  );
}
