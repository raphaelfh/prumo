import * as React from 'react';
import * as TooltipPrimitive from '@radix-ui/react-tooltip';

import {cn} from '@/lib/utils';

// One timing for the whole app (spec 2026-09-12 § 3): the first tooltip waits
// long enough not to flicker under a sweeping mouse; its peers open at once.
const DELAY_MS = 400;
const SKIP_DELAY_MS = 300;

const ProviderMounted = React.createContext(false);

function TooltipProvider({
  delayDuration = DELAY_MS,
  skipDelayDuration = SKIP_DELAY_MS,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <ProviderMounted.Provider value>
      <TooltipPrimitive.Provider delayDuration={delayDuration} skipDelayDuration={skipDelayDuration} {...props} />
    </ProviderMounted.Provider>
  );
}

/**
 * App.tsx mounts the one provider. A component rendered on its own (a unit
 * test, a storybook-style harness) has none, and Radix throws without one —
 * which is why 38 call sites used to mount their own. Falling back here keeps
 * those renders working without a provider per call site.
 */
function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const mounted = React.useContext(ProviderMounted);
  const root = <TooltipPrimitive.Root {...props} />;
  return mounted ? root : <TooltipProvider>{root}</TooltipProvider>;
}

/**
 * A tooltip answers a hover or the keyboard. A focus the browser does not show, as one
 * given back to the button when its dialog closes after a mouse click, opens none: it
 * would stay until the next blur.
 */
const TooltipTrigger = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Trigger>
>(({onFocus, ...props}, ref) => (
  <TooltipPrimitive.Trigger
    ref={ref}
    onFocus={(event) => {
      onFocus?.(event);
      // Radix opens on every focus whose event is not prevented.
      if (!event.target.matches(':focus-visible')) event.preventDefault();
    }}
    {...props}
  />
));
TooltipTrigger.displayName = TooltipPrimitive.Trigger.displayName;

const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>
>(({className, sideOffset = 6, collisionPadding = 8, ...props}, ref) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      className={cn(
        // One tooltip look everywhere: small, rounded, a raised surface with a hairline
        // border. Never on touch: there is no hover, and a long-press must not leave one stuck.
        'z-50 max-w-xs rounded-lg border border-border bg-popover px-2 py-1 text-xs leading-4 text-popover-foreground shadow-elev-popover [@media(pointer:coarse)]:hidden',
        'duration-100 animate-in fade-in-0 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 motion-reduce:animate-none',
        className,
      )}
      {...props}
    />
  </TooltipPrimitive.Portal>
));
TooltipContent.displayName = TooltipPrimitive.Content.displayName;

export {Tooltip, TooltipTrigger, TooltipContent, TooltipProvider};
