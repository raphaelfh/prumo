/** The keys of the screens of a phase, for their side panel, and the switch for the single ones. */
import {KbdBadge} from '@/components/ui/kbd-badge';
import {t} from '@/lib/copy';
import {modifierLabel} from '@/lib/platform';
import {useSingleKeys} from '@/lib/singleKeys';
import type {ScreeningPhase} from '@/services/screeningService';

import {SingleKeysSwitch} from '../SingleKeysSwitch';

const TITLE_KEYS = [
  [['E'], 'keyExclude'],
  [['M'], 'keyMaybe'],
  [['I'], 'keyInclude'],
  [['U'], 'undo'],
  [['B'], 'keyLookAgain'],
  [['J'], 'keyNext'],
  [['K'], 'keyPrevious'],
  [['1', '9'], 'keyCriterion'],
  [['H'], 'keyMarks'],
  [['W'], 'keyTerms'],
  [['R'], 'keyShowNow'],
  [['L'], 'keyLine'],
  [['/'], 'keySearch'],
  [['Space'], 'keyCheck'],
  [['Enter'], 'keyEnter'],
  [['Esc'], 'keyEsc'],
  [['?'], 'keyShowKeys'],
] as const;

const FULL_TEXT_KEYS = [
  [['E'], 'keyAskReason'],
  [['1', '9'], 'keyReason'],
  [['N'], 'keyNotRetrieved'],
  [['I'], 'keyInclude'],
  [['U'], 'undo'],
  [['B'], 'keyLookAgain'],
  [['J'], 'keySkip'],
  [['K'], 'keyPrevious'],
  [['H'], 'keyMarks'],
  [['W'], 'keyTerms'],
  [['Space', 'Shift+Space', 'Page Up', 'Page Down', 'Up', 'Down', 'Home', 'End'], 'keyScroll'],
  [['R'], 'keyTurnPage'],
  [['mod+F'], 'keySearchPdf'],
  [['/'], 'keySearch'],
  [['Space'], 'keyCheck'],
  [['Enter'], 'keyEnter'],
  [['Esc'], 'keyEscQuestion'],
  [['?'], 'keyShowKeys'],
] as const;

interface KeysViewProps {
  phase: ScreeningPhase;
  /** `L` opens the line of the AI match here. */
  hasLine?: boolean;
  /** `R` shows the AI match before the answer. */
  hasShowNow?: boolean;
}

export function KeysView({phase, hasLine = false, hasShowNow = false}: KeysViewProps) {
  const singleKeys = useSingleKeys();
  const rows = phase === 'full_text' ? FULL_TEXT_KEYS : TITLE_KEYS;
  return (
    <div className="flex flex-col gap-4 p-3 text-[13px]">
      <dl className="flex flex-col gap-2">
        {rows.map(([bound, label]) => {
          if (!singleKeys && bound[0].length === 1) return null;
          if (label === 'keyLine' && !hasLine) return null;
          if (label === 'keyShowNow' && !hasShowNow) return null;
          const isDigits = label === 'keyReason' || label === 'keyCriterion';
          const keys = bound.map((key) => key.replace('mod', modifierLabel()));
          return (
            <div key={label} className="flex items-center justify-between gap-2">
              <dt className="text-foreground">{t('screeningRead', label)}</dt>
              <dd className="flex flex-wrap items-center justify-end gap-1 text-muted-foreground">
                <span className="sr-only">{keys.join(isDigits ? ` ${t('duplicates', 'keyTo')} ` : ', ')}</span>
                {keys.map((key, at) => (
                  <span key={key} className="contents">
                    {isDigits && at > 0 && <span aria-hidden="true">{t('duplicates', 'keyTo')}</span>}
                    {/* A key hint hides on touch, but here the keys are what the view says. */}
                    <KbdBadge keys={[key]} className="[@media(pointer:coarse)]:inline-flex" />
                  </span>
                ))}
              </dd>
            </div>
          );
        })}
      </dl>
      <SingleKeysSwitch />
    </div>
  );
}
