/** The switch for the single keys, under the list of keys in a side panel. */
import {useId} from 'react';

import {Label} from '@/components/ui/label';
import {Switch} from '@/components/ui/switch';
import {t} from '@/lib/copy';
import {setSingleKeys, useSingleKeys} from '@/lib/singleKeys';

export function SingleKeysSwitch() {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-3 border-t border-border/40 pt-3 first:border-t-0 first:pt-0">
      <div className="flex flex-col gap-0.5">
        <Label htmlFor={id}>{t('screeningRead', 'singleKeys')}</Label>
        <p id={`${id}-about`} className="text-muted-foreground">
          {t('screeningRead', 'singleKeysAbout')}
        </p>
      </div>
      <Switch id={id} aria-describedby={`${id}-about`} checked={useSingleKeys()} onCheckedChange={setSingleKeys} />
    </div>
  );
}
