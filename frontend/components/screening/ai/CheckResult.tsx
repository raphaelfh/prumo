/**
 * What the last random check found, on a page of its own: the figures as they were stored, what may have swayed
 * them, and the records the AI would have dropped, for who can review. Back goes to where it was opened.
 */
import {useEffect, useRef} from 'react';
import {useLocation, useNavigate} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {useSetHeaderBack} from '@/contexts/HeaderActionsContext';
import {useAiCheck, useAiMissed} from '@/hooks/screening/useAiCheck';
import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {t} from '@/lib/copy';
import {resultLines} from '@/lib/screening/aiOnly';
import {isAiMatchOn, isCheckOpen} from '@/lib/screening/home';
import type {ScreeningAiCheckRead} from '@/services/screeningAiService';
import type {ScreeningConfigRead} from '@/services/screeningService';

import {LoadingState} from '../ScreeningParts';
import {CheckLine} from './CheckLine';

interface CheckResultProps {
  projectId: string;
  config: ScreeningConfigRead;
}

export function CheckResult({projectId, config}: CheckResultProps) {
  const go = useScreeningGo();
  const navigate = useNavigate();
  // The first address of this visit has nothing behind it.
  const isFirst = useLocation().key === 'default';
  useSetHeaderBack({
    label: t('common', 'back'),
    onBack: () => (isFirst ? go('title_abstract', {}, {replace: true}) : void navigate(-1)),
  });
  const {data: check, isMissing, refetch} = useAiCheck(projectId, config, true);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => headingRef.current?.focus(), []);

  return (
    <div className="h-full overflow-y-auto p-4 min-[50rem]:p-6">
      <div className="flex max-w-[36em] flex-col gap-3 text-sm text-foreground">
        <h2 ref={headingRef} tabIndex={-1} className="text-base font-semibold outline-hidden">
          {t('screeningCheck', 'resultTitle')}
        </h2>
        {isCheckOpen(config) ? (
          <CheckLine projectId={projectId} config={config} />
        ) : (
          check && <Found projectId={projectId} config={config} check={check} />
        )}
        {isMissing && !isCheckOpen(config) && (
          <ErrorState message={t('screeningCheck', 'orderFailed')} onRetry={() => void refetch()} />
        )}
        {!check && !isMissing && <LoadingState />}
      </div>
    </div>
  );
}

function Found({projectId, config, check}: CheckResultProps & {check: ScreeningAiCheckRead}) {
  const lines = resultLines(check);
  const {result, check_id: checkId, ended_how: how} = check;
  if (!result || !checkId) {
    let text = t('screeningCheck', 'noResult');
    if (how === 'given_up') text = t('screeningCheck', 'givenUp');
    else if (how === 'too_few') text = t('screeningCheck', 'tooFew');
    return <p>{text}</p>;
  }
  return (
    <>
      {lines.map((line, at) => (
        <p key={line} className={at === 0 ? undefined : 'text-[13px] text-muted-foreground'}>
          {line}
        </p>
      ))}
      {result.dropped > 0 && config.can_review && isAiMatchOn(config) && <Missed projectId={projectId} checkId={checkId} />}
    </>
  );
}

function Missed({projectId, checkId}: {projectId: string; checkId: string}) {
  const {data, isError, refetch} = useAiMissed(projectId, checkId, true);
  return (
    <section aria-label={t('screeningCheck', 'missed')} className="flex flex-col gap-2 border-t border-border/40 pt-3">
      <h3 className="text-[13px] font-semibold">{t('screeningCheck', 'missed')}</h3>
      {isError && !data && (
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          <p>{t('screeningCheck', 'missedFailed')}</p>
          <Button type="button" variant="outline" size="xs" onClick={() => void refetch()}>
            {t('screeningHome', 'retry')}
          </Button>
        </div>
      )}
      <ul className="flex flex-col gap-3">
        {data?.map(({assignment_id: id, title, criterion, quote}) => (
          <li key={id} className="flex flex-col gap-0.5 wrap-anywhere">
            <p>{title}</p>
            {criterion && <p className="text-[13px] text-muted-foreground">{criterion}</p>}
            {quote && <blockquote className="border-l-2 border-border pl-2 text-[13px]">{quote}</blockquote>}
          </li>
        ))}
      </ul>
    </section>
  );
}
