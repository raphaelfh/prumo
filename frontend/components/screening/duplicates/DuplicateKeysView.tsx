/** The keys that the Duplicates screen binds now, for its side panel: single keys, all of them. */
import {KbdBadge} from '@/components/ui/kbd-badge';
import {t} from '@/lib/copy';
import {useSingleKeys} from '@/lib/singleKeys';

import {SingleKeysSwitch} from '../SingleKeysSwitch';

const KEYS = [
  [['S'], 'sameRecord'],
  [['D'], 'keyDifferent'],
  [['2', '9'], 'keyTick'],
  [['U'], 'undo'],
  [['J'], 'nextGroup'],
  [['K'], 'previousGroup'],
  [['?'], 'keyShowKeys'],
] as const;

/** A key hint hides on touch, but here the keys are what the view says. */
const Key = ({name}: {name: string}) => (
  <KbdBadge keys={[name]} className="[@media(pointer:coarse)]:inline-flex" />
);

export function DuplicateKeysView() {
  const singleKeys = useSingleKeys();
  return (
    <div className="flex flex-col gap-4 p-3 text-[13px]">
      {singleKeys && (
        <dl className="flex flex-col gap-2">
          {KEYS.map(([[first, last], label]) => (
            <div key={label} className="flex items-center justify-between gap-2">
              <dt className="text-foreground">{t('duplicates', label)}</dt>
              <dd className="flex items-center gap-1 text-muted-foreground">
                <span className="sr-only">{last ? `${first} ${t('duplicates', 'keyTo')} ${last}` : first}</span>
                <Key name={first} />
                {last && (
                  <>
                    <span aria-hidden="true">{t('duplicates', 'keyTo')}</span>
                    <Key name={last} />
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <SingleKeysSwitch />
    </div>
  );
}
