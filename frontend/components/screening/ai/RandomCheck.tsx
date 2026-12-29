/**
 * Setup's block of the random check. Open: how far it is, what it holds back, and for a manager giving it up.
 * Else the way to the last result, and for a manager the start, folded: what it is and what cannot be undone.
 */
import {useState, type ReactNode} from 'react';

import {AppDialog} from '@/components/patterns/AppDialog';
import {SettingsGroup} from '@/components/settings';
import {Button} from '@/components/ui/button';
import {hasRandomCheck, useAiCheck, useWriteAiCheck} from '@/hooks/screening/useAiCheck';
import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {checkErrorMessage, whyNotText} from '@/lib/screening/aiOnly';
import {count} from '@/lib/screening/aiView';
import {isAiMatchChosen, isCheckOpen} from '@/lib/screening/home';
import type {ScreeningAiCheckRead} from '@/services/screeningAiService';
import type {ScreeningConfigRead} from '@/services/screeningService';

import {useSetupPlace} from '../title/setupPlace';
import {CheckLine} from './CheckLine';
import {Fold} from './Fold';

interface RandomCheckProps {
  projectId: string;
  config: ScreeningConfigRead;
}

export function RandomCheck({projectId, config}: RandomCheckProps) {
  const {isOpen, leave} = useSetupPlace();
  const go = useScreeningGo();
  const checking = isCheckOpen(config);
  const {data: check} = useAiCheck(projectId, config, isOpen && (checking || isAiMatchChosen(config)));
  const write = useWriteAiCheck(projectId);
  if (!hasRandomCheck(config) || !check) return null;

  /** The controls go: the page says how it is now. */
  const toPage = () => {
    leave();
    go('title_abstract', {}, {state: {toHeading: true}});
  };
  const failed = write.isError && (
    <p role="alert" className="text-destructive">
      {checkErrorMessage(write.error)}
    </p>
  );
  if (checking) {
    return (
      <Block>
        <CheckLine projectId={projectId} config={config} isShown={isOpen} />
        <p className="text-muted-foreground">{t('screeningCheck', 'hidden')}</p>
        {config.can_manage && (
          <GiveUp
            pool={check.pool ?? null}
            onConfirm={() => write.mutate({action: 'give_up', checkId: check.check_id ?? undefined}, {onSuccess: toPage})}
          />
        )}
        {failed}
      </Block>
    );
  }

  const mayStart = config.can_manage && typeof check.can_start === 'boolean';
  if (!check.result && !mayStart) return null;
  return (
    <Block>
      {check.result && (
        <Button type="button" variant="outline" size="sm" onClick={() => go('ai_check')}>
          {t('screeningCheck', 'seeResult')}
        </Button>
      )}
      {mayStart && (
        <Fold label={t('screeningCheck', 'about')}>
          <Start check={check} isBusy={write.isBusy} onStart={() => write.mutate({action: 'start'}, {onSuccess: toPage})} />
        </Fold>
      )}
      {failed}
    </Block>
  );
}

function Block({children}: {children: ReactNode}) {
  return (
    <section aria-label={t('screeningCheck', 'title')} className="border-t border-border/40 pt-3">
      <SettingsGroup title={t('screeningCheck', 'title')}>
        <div className="flex flex-col items-start gap-2 text-[13px] text-foreground">{children}</div>
      </SettingsGroup>
    </section>
  );
}

function Start({check, isBusy, onStart}: {check: ScreeningAiCheckRead; isBusy: boolean; onStart: () => void}) {
  const {can_start: canStart, why_not: why, pool} = check;
  return (
    <div className="flex flex-col items-start gap-2">
      <p>{t('screeningCheck', 'what')}</p>
      {!canStart && why && <p className="text-muted-foreground">{whyNotText(why)}</p>}
      {canStart && (
        <>
          <p>{t('screeningCheck', 'howMany')}</p>
          <p>{t('screeningCheck', 'hidden')}</p>
          {typeof pool === 'number' && <p>{fill(t('screeningCheck', 'once'), {n: count(pool)})}</p>}
          <Button type="button" size="sm" aria-disabled={isBusy} onClick={onStart}>
            {t('screeningCheck', 'start')}
          </Button>
        </>
      )}
    </div>
  );
}

function GiveUp({pool, onConfirm}: {pool: number | null; onConfirm: () => void}) {
  const [asks, setAsks] = useState(false);
  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setAsks(true)}>
        {t('screeningCheck', 'giveUp')}
      </Button>
      <AppDialog
        open={asks}
        onOpenChange={setAsks}
        title={t('screeningCheck', 'giveUpTitle')}
        description={
          pool === null
            ? t('screeningCheck', 'giveUpFinalUncounted')
            : fill(t('screeningCheck', 'giveUpFinal'), {n: count(pool)})
        }
        confirmLabel={t('screeningCheck', 'giveUp')}
        confirmVariant="destructive"
        onConfirm={() => {
          setAsks(false);
          onConfirm();
        }}
      >
        {null}
      </AppDialog>
    </>
  );
}
