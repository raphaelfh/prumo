import * as React from "react";
import {Slot} from "@radix-ui/react-slot";
import {cva, type VariantProps} from "class-variance-authority";

import {cn} from "@/lib/utils";
import {COARSE_HIT} from "./touch";

// Ghost is the icon-button and quiet-action look: nothing painted at rest, a faint
// fill on hover, a stronger one while pressed / open / on. The fill is foreground
// alpha, so it reads in both themes; the focus ring stays a ring.
const GHOST =
  "hover:bg-foreground/[0.06] hover:text-accent-foreground active:bg-foreground/10 aria-pressed:bg-foreground/10 aria-expanded:bg-foreground/10 data-[state=open]:bg-foreground/10 data-[state=on]:bg-foreground/10";

const buttonVariants = cva(
  // No `text-sm` here: font size is per-size (below). ONE radius for every
  // button (`rounded-lg`, the field radius); hover, active and disabled live
  // here too, so no call site restyles them.
  "relative inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium ring-offset-background transition-colors duration-75 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        // The border of a filled one shows in forced colours only, which drop the fill.
        default: "border border-transparent bg-primary text-primary-foreground hover:bg-primary-hover active:bg-primary-hover active:brightness-95",
        destructive: "border border-transparent bg-destructive text-destructive-foreground hover:bg-destructive/90 active:bg-destructive/80",
        outline: "border border-input bg-background hover:bg-accent hover:text-accent-foreground active:bg-accent/80",
        secondary: "border border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/80 active:bg-secondary/70",
        ghost: GHOST,
        link: "text-primary underline-offset-4 hover:underline",
      },
      // Named by ROLE, not by location. `sm` is the chrome tier at the h-7
      // density `frontend-ux` specifies, and it is what a Button renders
      // WITHOUT a size prop (see defaultVariants). `default` (h-10) is the
      // CTA size: empty states, auth, marketing.
      // Never override height, text size, padding, radius or fill in a call
      // site's className: scripts/fitness/check_button_scale.py fails the build.
      //
      // Painted size and touch target are separate (touch.ts): on a coarse pointer
      // default stays 40px, sm paints 36px, xs 32px and the icon sizes a 36px square, each reaching the
      // 44px target through a transparent after: box. Nothing is ever painted 44px.
      size: {
        default: `h-10 px-4 py-2 text-sm ${COARSE_HIT}`,
        sm: `h-7 px-2.5 text-[13px] ${COARSE_HIT} [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:px-3.5 [@media(pointer:coarse)]:text-sm`,
        xs: `h-6 px-2 text-xs [&_svg]:size-3.5 ${COARSE_HIT} [@media(pointer:coarse)]:h-8 [@media(pointer:coarse)]:px-3 [@media(pointer:coarse)]:text-[13px]`,
        icon: `h-7 w-7 text-[13px] ${COARSE_HIT} [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9`,
        "icon-xs": `h-6 w-6 text-xs [&_svg]:size-3.5 ${COARSE_HIT} [@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:w-9`,
      },
      // In a narrow table cell: the label goes on to a second line, and the button grows with it.
      wraps: {
        true: "h-auto min-h-7 whitespace-normal py-1 text-left [@media(pointer:coarse)]:h-auto [@media(pointer:coarse)]:min-h-9",
      },
    },
    defaultVariants: {
      variant: "default",
      // The compact tier is the DEFAULT, so the buttons that never named
      // a size stop rendering a 40px CTA in dense chrome. A CTA opts IN with
      // size="default" rather than inheriting one by omission.
      size: "sm",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, wraps, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return <Comp className={cn(buttonVariants({ variant, size, wraps, className }))} ref={ref} {...props} />;
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
