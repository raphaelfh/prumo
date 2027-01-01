import {Link} from 'react-router';

import {SHOW_NUMBERS} from '@/lib/analysis/showNumbers';
import {t} from '@/lib/copy';

/** The way to the questions whose numbers go in the analysis, for a manager. */
export function ChooseNumbersLink({projectId, onClick}: {projectId: string; onClick?: () => void}) {
  return (
    <Link
      className="text-[13px] underline"
      to={`/projects/${projectId}?tab=extraction&extractionTab=configuration`}
      state={SHOW_NUMBERS}
      onClick={onClick}
    >
      {t('analysis', 'setupLink')}
    </Link>
  );
}
