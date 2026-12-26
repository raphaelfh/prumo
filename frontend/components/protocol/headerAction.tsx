/** The shape of a header action, and its button: shared by the header and by what adds actions to it. */
import type {LucideIcon} from 'lucide-react';
import type {ReactNode} from 'react';

import {Button, type ButtonProps} from '@/components/ui/button';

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

export function LabelledButton({
  action: {label, short, icon: Icon, onSelect, disabled},
  id,
  variant = 'ghost',
}: {
  action: HeaderAction;
  id: string;
  variant?: ButtonProps['variant'];
}) {
  return (
    <Button
      id={id}
      variant={variant}
      size="sm"
      className="hidden @[24rem]/headerbar:inline-flex"
      title={label}
      aria-label={short && label}
      disabled={disabled}
      onClick={onSelect}>
      <Icon className="h-3.5 w-3.5 @[46.25rem]/headerbar:mr-1.5" strokeWidth={1.5} aria-hidden="true" />
      <span className="sr-only @[46.25rem]/headerbar:not-sr-only">{short ?? label}</span>
    </Button>
  );
}
