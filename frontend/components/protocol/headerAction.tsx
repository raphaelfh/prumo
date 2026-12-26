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
  /** The bar width, in rem, from which the control is drawn: a key of `MENU_GONE`. */
  from: keyof typeof MENU_GONE;
}

/** The class that takes More actions away once every control folded into it is drawn, by the widest. */
export const MENU_GONE = {
  27.5: '@[27.5rem]/headerbar:hidden',
  30.75: '@[30.75rem]/headerbar:hidden',
  37.5: '@[37.5rem]/headerbar:hidden',
  61.75: '@[61.75rem]/headerbar:hidden',
};

/** The bar width from which a button shows its words; under it, the icon alone, named by `title`. */
export interface Fold {
  words: string;
  icon: string;
}

/*
 * The thresholds of the bar (container `headerbar`, the top bar's own width): each is where the
 * whole bar, breadcrumb included, still fits on one line with those words. Written out in full, as
 * Tailwind reads them from the source.
 *
 * An icon button is 36px and a gap of 6 with a mouse, 44px and a gap of 6 by touch; a sum takes the
 * touch sizes where they are larger. Export is in every sum (not on the start box), with a word of
 * about 96px with its gap. Where More actions goes as Export arrives, an Export icon takes its place
 * and the word adds 96 - 42 = 54px (by touch 96 - 50 = 46, so 54 is kept); where More stays with
 * Withdraw, Export adds its whole width: 96px with the word, 50px as an icon by touch.
 * `besideMark` 900 + 54 = 954, taken as 956. `mark` 992 + 54 = 1046, taken as 1048. `besideFinal`
 * 1344 + 96 = 1440. `record` (1120) and the final mark's label (988) have only Export's icon more:
 * nothing where More goes, and where Withdraw keeps it, 50px to be found in the room they had.
 */
export const FOLD = {
  /** 740px: Save, in every state. */
  save: {words: 'sr-only @[46.25rem]/headerbar:not-sr-only', icon: '@[46.25rem]/headerbar:mr-1.5'},
  /** 824px: Connect and Versions with nothing of the final mark beside them. By touch, with "Nothing
   * missing", Export and Save's word, the page's name is cut under about 821px. */
  alone: {words: 'sr-only @[51.5rem]/headerbar:not-sr-only', icon: '@[51.5rem]/headerbar:mr-1.5'},
  /** 956px: Connect and Versions beside Mark as final, or beside the final mark's label for who cannot
   * edit; Export where nothing of the final mark is offered. */
  besideMark: {words: 'sr-only @[59.75rem]/headerbar:not-sr-only', icon: '@[59.75rem]/headerbar:mr-1.5'},
  /** 1048px: Mark as final, and Export beside it. */
  mark: {words: 'sr-only @[65.5rem]/headerbar:not-sr-only', icon: '@[65.5rem]/headerbar:mr-1.5'},
  /** 1120px: Record amendment. */
  record: {words: 'sr-only @[70rem]/headerbar:not-sr-only', icon: '@[70rem]/headerbar:mr-1.5'},
  /** 1440px: Connect, Versions and Export beside the final mark's label, for who can edit. */
  besideFinal: {words: 'sr-only @[90rem]/headerbar:not-sr-only', icon: '@[90rem]/headerbar:mr-1.5'},
} satisfies Record<string, Fold>;

/** The bar width from which a button is drawn at all; under it, it is an item of More actions. */
export const DRAWN = {
  /** 440px: Connect and Versions. By touch, with Export and Save, the page's name is cut under 439px. */
  alone: '@[27.5rem]/headerbar:inline-flex',
  /** 492px: Mark as final or Record amendment. By touch, under 491px it cuts the page's name in the breadcrumb. */
  mark: '@[30.75rem]/headerbar:inline-flex',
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
