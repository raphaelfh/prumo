/** The shape of a header action, and its button: shared by the header and by what adds actions to it. */
import type {LucideIcon} from 'lucide-react';
import type {ReactNode} from 'react';

import {Button, type ButtonProps} from '@/components/ui/button';
import {cn} from '@/lib/utils';

/** One action of the bar: a menu item, or a button and a menu item in turn. */
export interface HeaderAction {
  id: string;
  label: string;
  /** Painted on the button in place of `label`, which stays its name and the menu item's words. */
  short?: string;
  icon: LucideIcon;
  onSelect: () => void;
  disabled?: boolean;
}

/** A button of the bar that becomes an item of More actions where there is no room for it. */
export interface Foldable {
  action: HeaderAction;
  buttonId: string;
  button: ReactNode;
  /** An item that only informs: muted, and choosing it does nothing. */
  inert?: boolean;
}

/** The bar width from which a button shows its words; under it, the icon alone, named by `title`. */
export interface Fold {
  words: string;
  icon: string;
}

/*
 * The thresholds of the bar (container `headerbar`, the top bar's own width): each is where the
 * whole bar, breadcrumb included, still fits on one line with those words. Written out in full, as
 * Tailwind reads them from the source.
 */
export const FOLD = {
  /** 740px: Connect and Versions with nothing of the final mark beside them; Save in every state. */
  alone: {words: 'sr-only @[46.25rem]/headerbar:not-sr-only', icon: '@[46.25rem]/headerbar:mr-1.5'},
  /** 900px: Connect and Versions beside Mark as final, or beside the final mark's label for who cannot edit. */
  besideMark: {words: 'sr-only @[56.25rem]/headerbar:not-sr-only', icon: '@[56.25rem]/headerbar:mr-1.5'},
  /** 992px: Mark as final. */
  mark: {words: 'sr-only @[62rem]/headerbar:not-sr-only', icon: '@[62rem]/headerbar:mr-1.5'},
  /** 1120px: Record amendment. */
  record: {words: 'sr-only @[70rem]/headerbar:not-sr-only', icon: '@[70rem]/headerbar:mr-1.5'},
  /** 1344px: Connect and Versions beside the final mark's label, for who can edit. */
  besideFinal: {words: 'sr-only @[84rem]/headerbar:not-sr-only', icon: '@[84rem]/headerbar:mr-1.5'},
} satisfies Record<string, Fold>;

/** The bar width from which a button is drawn at all; under it, it is an item of More actions. */
export const DRAWN = {
  /** 384px: Connect and Versions. */
  alone: '@[24rem]/headerbar:inline-flex',
  /** 480px: Mark as final or Record amendment. On a phone it would cut the page's name in the breadcrumb. */
  mark: '@[30rem]/headerbar:inline-flex',
};

export function LabelledButton({
  action: {label, short, icon: Icon, onSelect, disabled},
  id,
  fold,
  drawn = DRAWN.alone,
  variant = 'ghost',
}: {
  action: HeaderAction;
  id: string;
  fold: Fold;
  /** One of `DRAWN`. */
  drawn?: string;
  variant?: ButtonProps['variant'];
}) {
  return (
    <Button
      id={id}
      variant={variant}
      size="sm"
      className={cn('hidden', drawn)}
      title={label}
      aria-label={short && label}
      disabled={disabled}
      onClick={onSelect}>
      <Icon className={cn('h-3.5 w-3.5', fold.icon)} strokeWidth={1.5} aria-hidden="true" />
      <span className={fold.words}>{short ?? label}</span>
    </Button>
  );
}
