/** A menu whose choices open a panel or a dialog, which takes the focus and gives it back to the menu's button. */
import {useRef, type ReactNode} from 'react';

import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';

export interface Choice {
  label: string;
  act: (trigger: HTMLElement) => void;
}

/** `children`: the trigger, one element that accepts a ref. */
export function ChoiceMenu({choices, children}: {choices: Choice[]; children: ReactNode}) {
  const trigger = useRef<HTMLButtonElement>(null);
  /** What was chosen waits for the menu to close: until then the menu holds the focus. */
  const chosen = useRef<Choice['act'] | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger ref={trigger} asChild>
        {children}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        onCloseAutoFocus={(event) => {
          const act = chosen.current;
          if (!act || !trigger.current) return;
          chosen.current = null;
          // Radix would give the focus back after the panel took it.
          event.preventDefault();
          // The trigger first: what opens now returns the focus to what holds it.
          trigger.current.focus();
          act(trigger.current);
        }}
      >
        {choices.map(({label, act}) => (
          <DropdownMenuItem
            key={label}
            className="[@media(pointer:coarse)]:min-h-11"
            onSelect={() => {
              chosen.current = act;
            }}
          >
            {label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
