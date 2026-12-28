/**
 * Setup's block of the AI match: how far the reading is, the line where one person decides, and for a
 * manager the one step there is. Everybody else reads the same sentences. Closed, it asks for nothing.
 */
import {useEffect, useRef} from 'react';

import {SettingsGroup} from '@/components/settings';
import {Button} from '@/components/ui/button';
import {
  useAiOffer,
  useAiReading,
  useSetAiLine,
  useStartAiReading,
} from '@/hooks/screening/useScreeningAi';
import {useLineMoved} from '@/hooks/screening/useLineMoved';
import {useScreeningPolicy} from '@/hooks/screening/useScreeningPolicy';
import {t} from '@/lib/copy';
import {aiStep, countLine, readLine, stateLine} from '@/lib/screening/aiView';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {whoDecides} from '@/lib/screening/home';
import type {ScreeningAiProgressRead} from '@/services/screeningAiService';
import type {ScreeningConfigRead} from '@/services/screeningService';

import {useSetupPlace} from '../title/setupPlace';
import {ConsentOffer} from './ConsentOffer';
import {LineControl} from './LineControl';
import {OfferProblem} from './OfferProblem';

interface AiMatchProps {
  projectId: string;
  config: ScreeningConfigRead;
}

/** The criteria are other ones, or nobody agreed: the server takes no line by hand. Only a manager is told why. */
const refusesLine = ({state, why}: ScreeningAiProgressRead) =>
  state === 'stopped' && (why === 'criteria_changed' || why === null);

export function AiMatch({projectId, config}: AiMatchProps) {
  const {isOpen, lineAsked} = useSetupPlace();
  const canManage = config.can_manage;
  const sectionRef = useRef<HTMLElement>(null);

  const {data: progress, isError, refetch} = useAiReading(projectId, isOpen);
  const mayRead = progress?.state === 'done' || (progress?.state === 'stopped' && progress.why !== 'no_progress');
  const offer = useAiOffer(projectId, isOpen && canManage && mayRead);
  const start = useStartAiReading(projectId);
  const moveLine = useSetAiLine(projectId);
  const policy = useScreeningPolicy(projectId, isOpen && canManage);
  const policyId = policy.data?.title_abstract?.id;
  const moved = useLineMoved(projectId, progress?.line, isOpen);

  // Once for each time it is asked for, and not before the slider can be there.
  const answered = useRef(0);
  const isSettled = (progress !== undefined || isError) && !(canManage && policy.isPending);
  useEffect(() => {
    if (!isOpen || !isSettled || answered.current === lineAsked) return;
    answered.current = lineAsked;
    // After the panel, which gives the focus to its heading in the same step.
    queueMicrotask(() => {
      const section = sectionRef.current;
      const panel = section?.closest('[id^="side-panel:"]');
      const active = document.activeElement;
      // The person went on meanwhile.
      if (panel && active !== document.body && !panel.contains(active)) return;
      (section?.querySelector<HTMLElement>('input[type="range"]') ?? section)?.focus();
      // With the button under the slider, not only the slider.
      section?.scrollIntoView?.({block: 'nearest'});
    });
  }, [isOpen, isSettled, lineAsked]);

  const step = progress && canManage ? aiStep(progress, offer.data) : null;
  const press = () => {
    if (step === null || start.isBusy || offer.isFetching) return;
    start.mutate(
      step.kind === 'continue'
        ? {action: 'continue'}
        : {action: 'read', ...(step.kind === 'consent' ? {consent: step.offer} : {})},
      {
        // The button goes away: the focus stays in the block.
        onSuccess: () => {
          const section = sectionRef.current;
          if (section?.contains(document.activeElement) || document.activeElement === document.body) section?.focus();
        },
      },
    );
  };
  const failed = start.error ?? moveLine.error;

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-label={t('screeningAi', 'title')}
      className="rounded-sm border-t border-border/40 pt-3 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
    >
      <SettingsGroup title={t('screeningAi', 'title')}>
        <div className="flex flex-col gap-3 text-[13px] text-foreground">
          {!progress && isError && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-destructive">{t('screeningAi', 'notLoaded')}</p>
              <Button type="button" variant="outline" size="xs" onClick={() => void refetch()}>
                {t('screeningHome', 'retry')}
              </Button>
            </div>
          )}
          {progress && (
            <div className="flex flex-col items-start gap-1">
              {progress.why !== 'criteria_changed' && <p>{readLine(progress)}</p>}
              <p role="status" className="empty:hidden">
                {stateLine(progress, offer.data)}
              </p>
              {canManage && mayRead && offer.isError && (
                <OfferProblem
                  projectId={projectId}
                  error={offer.error}
                  isSaid={progress.why === 'key_lost'}
                  onRetry={() => void offer.refetch()}
                />
              )}
              {step?.kind !== 'consent' && <p className="empty:hidden">{countLine(progress.no_abstract, 'noAbstract')}</p>}
              {step?.kind !== 'consent' && (
                <p className="empty:hidden">
                  {countLine(step?.kind === 'read' ? step.notRead : progress.failed, 'notRead')}
                </p>
              )}
              {step?.kind === 'consent' && <ConsentOffer offer={step.offer} />}
              {step && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-1"
                  aria-disabled={start.isBusy || offer.isFetching}
                  onClick={press}
                >
                  {t('screeningAi', step.kind === 'continue' ? 'continue' : 'readThem')}
                </Button>
              )}
            </div>
          )}
          {progress && whoDecides(config).title_abstract === 'two_people' && <p>{t('screeningAi', 'whenBoth')}</p>}
          {progress?.line && (progress.read > 0 || progress.line.value !== null) && (
            <div className="flex flex-col gap-1">
              <p className="text-xs text-muted-foreground">{t('screeningAi', 'means')}</p>
              {moved && <p>{moved}</p>}
              <LineControl
                line={progress.line}
                canSet={canManage && policyId !== undefined && !refusesLine(progress)}
                canStart={step === null}
                isSaving={moveLine.isBusy}
                onSet={(value) => {
                  if (policyId !== undefined) moveLine.mutate({value, policyId});
                }}
              />
              <p className="text-xs text-muted-foreground">
                {t('screeningAi', 'lineRule')}
                {canManage && progress.line.by_hand && ` ${t('screeningAi', 'lineEnds')}`}
              </p>
            </div>
          )}
          <p role="alert" className="text-destructive empty:hidden">
            {failed && screeningErrorMessage(failed)}
          </p>
        </div>
      </SettingsGroup>
    </section>
  );
}
