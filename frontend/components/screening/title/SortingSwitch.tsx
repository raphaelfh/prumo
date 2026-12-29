/**
 * Setup's section on the order of the title/abstract records: each person's own switch, in which order they
 * read now, and what the sorting does. It reads its own state, so Setup is the same wherever it opens. An API that does not
 * sort answers 404, and the section is not there.
 */
import {useId, useState} from 'react';

import {SettingsGroup} from '@/components/settings';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Switch} from '@/components/ui/switch';
import {useScreeningOrder, useSetScreeningOrder} from '@/hooks/screening/useScreeningOrder';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {count} from '@/lib/screening/aiView';
import type {ScreeningOrderRead} from '@/services/screeningService';

/** The answers of each kind before the first order. */
const EACH = 5;

/** In which order this person reads. Fewer than 5 and 5 after an order, by Undo, keep the order there is. */
function orderText({is_on: isOn, learned_at: learnedAt, learned_from: from, kept, excluded}: ScreeningOrderRead): string {
  if (!isOn) return t('screeningHome', 'orderOff');
  if (learnedAt !== null) return fill(t('screeningHome', 'orderSorted'), {n: count(from ?? 0)});
  if (kept >= EACH && excluded >= EACH) return t('screeningHome', 'orderDue');
  return fill(t('screeningHome', 'orderLearning'), {kept: count(kept), excluded: count(excluded)});
}

export function SortingSwitch({projectId}: {projectId: string}) {
  const id = useId();
  const order = useScreeningOrder(projectId, true);
  const save = useSetScreeningOrder(projectId);
  /** The line stays, with its button, while it is read again. */
  const [isRetrying, setIsRetrying] = useState(false);
  const isUnknown = order.error instanceof ApiError && order.error.status === 404;
  if (!order.data && !isRetrying && (!order.isError || isUnknown)) return null;
  const retry = () => {
    setIsRetrying(true);
    void order.refetch().then(() => setIsRetrying(false));
  };
  return (
    <section aria-label={t('screeningHome', 'sortingTitle')} className="border-t border-border/40 pt-3">
      <SettingsGroup title={t('screeningHome', 'sortingTitle')}>
        {order.data ? (
          <>
            <div className="flex items-center justify-between gap-3 [@media(pointer:coarse)]:min-h-11">
              <Label htmlFor={id}>{t('screeningHome', 'sortingSwitch')}</Label>
              <Switch
                id={id}
                aria-describedby={`${id}-about`}
                checked={save.isPending ? save.variables : order.data.is_on}
                // Not the native `disabled`, which would drop the focus while the save runs.
                aria-disabled={save.isPending}
                className="aria-disabled:opacity-50"
                onCheckedChange={(isOn) => {
                  if (!save.isPending) save.mutate(isOn);
                }}
              />
            </div>
            <p role="alert" className="text-[13px] text-destructive empty:hidden">
              {/* A save whose response was lost may show as made once the state is read again. */}
              {save.isError && save.variables !== order.data.is_on && t('screeningHome', 'sortingNotSaved')}
            </p>
            <p className="text-[13px] text-foreground">{orderText(order.data)}</p>
            <p id={`${id}-about`} className="text-xs text-muted-foreground">
              {t('screeningHome', 'sortingAbout')}
            </p>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <p className="text-destructive">{t('screeningHome', 'sortingNotLoaded')}</p>
            <Button type="button" variant="outline" size="xs" onClick={retry}>
              {t('screeningHome', 'retry')}
            </Button>
          </div>
        )}
      </SettingsGroup>
    </section>
  );
}
