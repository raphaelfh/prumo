/**
 * "Add as key term to", over the words selected in title or abstract. It hangs on the body itself, so
 * the answer keys wait while it is there and the bar says so (`useAnswerKeys`). It takes no focus and
 * leaves the selection, so copy works; an arrow goes into it.
 *
 * With a mouse it stands beside the words. On touch the system's own menu is there, so it stands just
 * above the answer bar, and words it would cover are scrolled above it.
 */
import {useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useRef, type Ref, type RefObject} from 'react';
import {createPortal} from 'react-dom';

import {SELECTION_MENU, useTextSelection} from '@/hooks/screening/useTextSelection';
import {useIsCoarsePointer} from '@/hooks/use-mobile';
import {isTypingTarget} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import {firstText} from '@/lib/screening/selectedWords';
import type {TermTarget} from '@/lib/screening/termTargets';
import {singleKeysOn} from '@/lib/singleKeys';
import {cn} from '@/lib/utils';

const GAP_PX = 8;

interface SelectionMenuProps {
  targets: readonly TermTarget[];
  onPick: (text: string, target: TermTarget) => void;
  /** The box above the answer bar. */
  bodyRef: RefObject<HTMLElement | null>;
  /** Opens it over what is selected now; false where that is no word of the record. */
  openRef: Ref<() => boolean>;
}

/** What scrolls the words, also when it has nothing to scroll yet. */
function scrollBoxOf(element: HTMLElement | null): HTMLElement | null {
  let box = element?.parentElement ?? null;
  while (box && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement;
  return box;
}

export function SelectionMenu({targets, onPick, bodyRef, openRef}: SelectionMenuProps) {
  const isTouch = useIsCoarsePointer();
  const {selected, read, close} = useTextSelection(isTouch);
  useImperativeHandle(openRef, () => read);
  const ref = useRef<HTMLDivElement>(null);
  /** What had the focus before the menu. */
  const beforeRef = useRef<HTMLElement | null>(null);

  const range = selected?.range;
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!range || !menu) return;
    if (isTouch) {
      const bottom = bodyRef.current?.getBoundingClientRect().bottom ?? window.innerHeight;
      menu.style.bottom = `${window.innerHeight - bottom + GAP_PX}px`;
      const box = scrollBoxOf(firstText(range));
      if (!box) return;
      const covered = range.getBoundingClientRect().bottom + GAP_PX - menu.getBoundingClientRect().top;
      if (covered <= 0) return;
      box.style.paddingBottom = `${menu.offsetHeight + GAP_PX}px`;
      box.scrollTop += covered;
      return () => {
        box.style.paddingBottom = '';
      };
    }
    const place = () => {
      const words = range.getBoundingClientRect();
      const isAbove = words.bottom > window.innerHeight * 0.55;
      menu.style.top = isAbove ? '' : `${words.bottom + GAP_PX}px`;
      menu.style.bottom = isAbove ? `${window.innerHeight - words.top + GAP_PX}px` : '';
      menu.style.left = `${Math.max(GAP_PX, Math.min(words.left, window.innerWidth - menu.offsetWidth - GAP_PX))}px`;
    };
    place();
    window.addEventListener('scroll', place, {capture: true});
    window.addEventListener('resize', place);
    return () => {
      window.removeEventListener('scroll', place, {capture: true});
      window.removeEventListener('resize', place);
    };
  }, [range, isTouch, bodyRef]);

  const leave = () => {
    if (ref.current?.contains(document.activeElement)) beforeRef.current?.focus();
    close();
  };
  const pick = (target: TermTarget | undefined) => {
    if (!selected || selected.isTooMuch || !target || target.has(selected.text)) return;
    leave();
    getSelection()?.removeAllRanges();
    onPick(selected.text, target);
  };

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    const menu = ref.current;
    if (!menu || event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event)) return;
    const {key} = event;
    const isInside = menu.contains(document.activeElement);
    /** No other listener gets it: the page has the same digits, arrows and Esc. */
    const take = () => {
      event.preventDefault();
      event.stopPropagation();
    };
    if (key === 'Escape' || (key === 'Tab' && isInside)) {
      take();
      leave();
    } else if (/^[1-9]$/.test(key)) {
      if (!singleKeysOn()) return;
      take();
      if (!event.repeat) pick(targets.find(({number}) => number === Number(key)));
    } else if (key === 'ArrowDown' || key === 'ArrowUp' || (isInside && (key === 'Home' || key === 'End'))) {
      take();
      const rows = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')];
      if (!isInside) beforeRef.current = document.activeElement as HTMLElement | null;
      const at = rows.indexOf(document.activeElement as HTMLElement);
      if (key === 'Home' || (key === 'ArrowDown' && at === rows.length - 1)) rows[0].focus();
      else if (key === 'End' || (key === 'ArrowUp' && at <= 0)) rows[rows.length - 1].focus();
      else rows[key === 'ArrowDown' ? at + 1 : at - 1].focus();
    }
  });
  const isOpen = selected !== null;
  useEffect(() => {
    if (!isOpen) return;
    window.addEventListener('keydown', onKey, {capture: true});
    return () => window.removeEventListener('keydown', onKey, {capture: true});
  }, [isOpen]);

  if (!selected) return null;
  const rows: readonly (TermTarget | null)[] = selected.isTooMuch ? [null] : targets;
  return createPortal(
    <div
      ref={ref}
      role="menu"
      tabIndex={-1}
      aria-label={t('keyTerms', 'addTo')}
      {...{[SELECTION_MENU]: ''}}
      // The press would end the selection.
      onMouseDown={(event) => event.preventDefault()}
      className={cn(
        'fixed z-50 overflow-y-auto overscroll-contain rounded-md border border-border/50 bg-popover p-1 text-[13px] text-popover-foreground shadow-elev-header',
        isTouch ? 'inset-x-2 max-h-[40dvh]' : 'max-h-[40dvh] w-72',
      )}
    >
      {!selected.isTooMuch && (
        <p aria-hidden="true" className="px-2 py-1.5 text-muted-foreground">
          {t('keyTerms', 'addTo')}
        </p>
      )}
      {rows.map((target, at) => {
        const isThere = target?.has(selected.text) ?? false;
        return (
          <button
            key={at}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={target === null || isThere}
            onClick={() => pick(target ?? undefined)}
            className={cn(
              'flex w-full items-start gap-2 rounded-sm px-2 py-1.5 text-left leading-5 outline-hidden wrap-anywhere focus-visible:bg-accent focus-visible:text-accent-foreground [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:items-center',
              target === null || isThere ? 'text-muted-foreground' : 'hover:bg-muted/50',
            )}
          >
            {target && (
              <>
                <span className="w-5 shrink-0 text-right tabular-nums text-muted-foreground">{target.number}</span>{' '}
              </>
            )}
            <span className="min-w-0 flex-1">
              {target?.label ?? t('keyTerms', 'tooMuch')}
              {isThere && <span className="block text-xs">{t('keyTerms', 'alreadyThere')}</span>}
            </span>
          </button>
        );
      })}
    </div>,
    document.body,
  );
}
