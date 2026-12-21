/**
 * The manager's AI pre-screen surface: the run panel, the visibility switch and the calibration report. Loading, error
 * (with retry) and the empty state ("no pre-screen yet") are the panel's; the server decides who
 * may read or write (a manager reaches this view through the Calibration sub-view only).
 */
import {ErrorState} from '@/components/patterns/ErrorState';
import {useAiState} from '@/hooks/screening/useScreeningAi';
import {t} from '@/lib/copy';
import {screeningErrorMessage} from '@/lib/screening/errors';

import {LoadingState} from '../ScreeningParts';

import {AiRunPanel} from './AiRunPanel';
import {AiVisibilitySwitch} from './AiVisibilitySwitch';
import {CalibrationReport} from './CalibrationReport';

export function CalibrationView({projectId, enrolled}: {projectId: string; enrolled: number}) {
  const state = useAiState(projectId);

  if (state.isPending) return <LoadingState />;
  if (state.isError) {
    return (
      <ErrorState
        title={t('screening', 'loadErrorTitle')}
        message={screeningErrorMessage(state.error)}
        onRetry={() => void state.refetch()}
      />
    );
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4">
      <AiRunPanel projectId={projectId} run={state.data.run} enrolled={enrolled} />
      <AiVisibilitySwitch projectId={projectId} state={state.data} />
      <CalibrationReport projectId={projectId} />
    </div>
  );
}
