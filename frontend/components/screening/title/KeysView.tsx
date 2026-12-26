/** The keys of the title/abstract screens, for their side panel, and the switch for the single ones. */
import {KbdBadge} from '@/components/ui/kbd-badge';
import {t} from '@/lib/copy';
import {useSingleKeys} from '@/lib/singleKeys';

import {SingleKeysSwitch} from '../SingleKeysSwitch';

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
      <SingleKeysSwitch />
    </div>
  );
}
