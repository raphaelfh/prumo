/**
 * Setup's block of what the AI decided alone: the way to take all of it back, for a manager. It is there while the AI
 * is who decides, and after that while one of its decisions stands, whatever was chosen since; then not while a later
 * random check is open, as nothing of the AI is asked for. A project where the AI was never let decide asks nothing.
 */
import {SettingsGroup} from '@/components/settings';
import {useAiDecisions, useWriteAiDecisions} from '@/hooks/screening/useAiDecisions';
import {useStepAfterAnswer} from '@/hooks/screening/useStepAfterAnswer';
import {t} from '@/lib/copy';
import {decidingLine, takeBackLines} from '@/lib/screening/aiDecides';
import {checkErrorMessage} from '@/lib/screening/aiOnly';
import {isAiOnly, isCheckOpen} from '@/lib/screening/home';
import {TO_HEADING} from '@/lib/screening/place';
import type {ScreeningConfigRead} from '@/services/screeningService';

import {useSetupPlace} from '../title/setupPlace';
import {AskedButton} from './AskedButton';

export function TakeBack({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const {isOpen, leave} = useSetupPlace();
  const leadTo = useStepAfterAnswer();
  const isInForce = isAiOnly(config);
  const checking = isCheckOpen(config);
  const wasLetDecide = config.ai?.title_abstract.accepted === true;
  const read = useAiDecisions(projectId, config, isOpen && (isInForce || (wasLetDecide && !checking)));
  const write = useWriteAiDecisions(projectId);
  if (!read || !(isInForce || read.take_back.returned + read.take_back.answered > 0)) return null;

  const takeBack = () => {
    write.mutate(
      {action: 'take_back', expected: read.take_back},
      {
        // The button goes: the page says how many are left now.
        onSuccess: () => {
          leave();
          leadTo('title_abstract', TO_HEADING);
        },
      },
    );
  };
  return (
    <section aria-label={t('screeningAiOnly', 'title')} className="border-t border-border/40 pt-3">
      <SettingsGroup title={t('screeningAiOnly', 'title')}>
        <div className="flex flex-col items-start gap-2 text-[13px] text-foreground">
          <p>{decidingLine(read, checking).text}</p>
          <AskedButton
            label={t('screeningAiOnly', 'takeBack')}
            title={t('screeningAiOnly', 'takeBackTitle')}
            description={takeBackLines(read.take_back, isInForce)}
            isBusy={write.isBusy}
            onConfirm={takeBack}
          />
          {write.isError && (
            <p role="alert" className="text-destructive">
              {checkErrorMessage(write.error)}
            </p>
          )}
        </div>
      </SettingsGroup>
    </section>
  );
}
