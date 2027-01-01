import {Link} from 'react-router';

import {SHOW_NUMBERS} from '@/lib/analysis/showNumbers';
import {t} from '@/lib/copy';

/** No field is mapped to an analysis role yet: managers get the way to Configuration, members the next step. */
export function AnalysisSetupState({projectId, isManager}: {projectId: string; isManager: boolean}) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-16 text-center">
      <h3 className="text-[15px] font-medium">{t('analysis', 'setupTitle')}</h3>
      <p className="max-w-sm text-[13px] text-muted-foreground">
        {isManager ? t('analysis', 'setupManager') : t('analysis', 'setupMember')}
      </p>
      {isManager && (
        <Link
          className="text-[13px] underline"
          to={`/projects/${projectId}?tab=extraction&extractionTab=configuration`}
          state={SHOW_NUMBERS}
        >
          {t('analysis', 'setupLink')}
        </Link>
      )}
    </div>
  );
}
