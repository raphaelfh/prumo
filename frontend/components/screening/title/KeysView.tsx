/** The keys of the title/abstract screens, for their side panel, and the switch for the single ones. */
import {useId} from 'react';

import {KbdBadge} from '@/components/ui/kbd-badge';
import {Label} from '@/components/ui/label';
import {Switch} from '@/components/ui/switch';
import {t} from '@/lib/copy';
import {setSingleKeys, useSingleKeys} from '@/lib/singleKeys';

const KEYS = [
  ['E', 'keyExclude'],
  ['M', 'keyMaybe'],
  ['I', 'keyInclude'],
  ['U', 'undo'],
  ['B', 'keyLookAgain'],
  ['J', 'keyNext'],
  ['K', 'keyPrevious'],
  ['Space', 'keyCheck'],
  ['Enter', 'keyEnter'],
  ['Esc', 'keyEsc'],
  ['?', 'keyShowKeys'],
] as const;

export function KeysView() {
  const id = useId();
  const singleKeys = useSingleKeys();
  return (
    <div className="flex flex-col gap-4 p-3 text-[13px]">
      <dl className="flex flex-col gap-2">
        {KEYS.filter(([key]) => singleKeys || key.length > 1).map(([key, label]) => (
          <div key={key} className="flex items-center justify-between gap-2">
            <dt className="text-foreground">{t('screeningRead', label)}</dt>
            <dd>
              <span className="sr-only">{key}</span>
              {/* A key hint hides on touch, but here the keys are what the view says. */}
              <KbdBadge keys={[key]} className="[@media(pointer:coarse)]:inline-flex" />
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex items-start justify-between gap-3 border-t border-border/40 pt-3">
        <div className="flex flex-col gap-0.5">
          <Label htmlFor={id}>{t('screeningRead', 'singleKeys')}</Label>
          <p id={`${id}-about`} className="text-muted-foreground">
            {t('screeningRead', 'singleKeysAbout')}
          </p>
        </div>
        <Switch id={id} aria-describedby={`${id}-about`} checked={singleKeys} onCheckedChange={setSingleKeys} />
      </div>
    </div>
  );
}
