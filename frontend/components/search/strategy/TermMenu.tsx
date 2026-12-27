/** All that is done to a term, in one menu: how it is matched, a heading's options and its removal. */
import {MoreHorizontal} from 'lucide-react';
import {useRef, type RefObject} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {ViewMenu} from '@/components/search/strategy/ViewMenu';
import {
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {canBeNearby, type Term} from '@/lib/search/strategyDocument';

/** `ui/dropdown-menu.tsx` has no rule for touch. */
const TOUCH_ROW = '[@media(pointer:coarse)]:min-h-11';

interface TermMenuProps {
  term: Term;
  /** The view is on screen. */
  visible: boolean;
  disabled: boolean;
  /** MeSH is being asked. */
  meshPending: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onChange: (next: Term) => void;
  onSynonyms: (heading: string) => void;
  onRemove: () => void;
}

export function TermMenu(props: TermMenuProps) {
  const {term, visible, disabled, meshPending, triggerRef, onChange, onSynonyms, onRemove} = props;
  /** What was chosen waits for the menu to close: until then the menu holds the focus. */
  const chosen = useRef<(() => void) | null>(null);
  const choose = (act: () => void) => {
    chosen.current = act;
  };
  const text = term.kind === 'mesh' ? term.heading : term.text;
  return (
    <ViewMenu visible={visible}>
      <DropdownMenuTrigger asChild>
        <IconButton
          ref={triggerRef}
          data-term-menu
          size="icon-xs"
          label={fill(t('strategy', 'termOptions'), {term: text})}
          icon={<MoreHorizontal strokeWidth={1.5} aria-hidden="true" />}
          disabled={disabled}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="wrap-anywhere"
        onCloseAutoFocus={(event) => {
          const act = chosen.current;
          if (!act) return;
          chosen.current = null;
          event.preventDefault();
          // The trigger first: what goes with the choice moves the focus on from it.
          triggerRef.current?.focus();
          act();
        }}
      >
        {term.kind !== 'mesh' && canBeNearby(term.text) && (
          <>
            <DropdownMenuRadioGroup
              value={term.kind}
              onValueChange={(kind) => {
                // Choosing the chosen one asks for nothing.
                if ((kind === 'word' || kind === 'nearby') && kind !== term.kind) {
                  choose(() => onChange({kind, text: term.text}));
                }
              }}
            >
              <DropdownMenuRadioItem value="word" className={TOUCH_ROW}>
                {t('strategy', 'exactPhrase')}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="nearby" className={TOUCH_ROW}>
                {t('strategy', 'tagNearby')}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        {term.kind === 'mesh' && (
          <>
            <DropdownMenuCheckboxItem
              className={TOUCH_ROW}
              checked={term.narrower ?? true}
              onCheckedChange={(narrower) => choose(() => onChange({...term, narrower}))}
            >
              {t('strategy', 'narrower')}
            </DropdownMenuCheckboxItem>
            <DropdownMenuItem
              className={TOUCH_ROW}
              disabled={meshPending}
              onSelect={() => choose(() => onSynonyms(term.heading))}
            >
              {t('strategy', 'synonyms')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem className={TOUCH_ROW} onSelect={() => choose(onRemove)}>
          {t('strategy', 'remove')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </ViewMenu>
  );
}
