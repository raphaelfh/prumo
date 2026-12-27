import * as React from "react";
import {cva, type VariantProps} from "class-variance-authority";

import {cn} from "@/lib/utils";

// Same field look as Input (frontend-ux § Forms and fields). It grows with its
// content (`field-sizing-content`) from a one-row (`sm`, same height as the sm
// Input) or two-row minimum up to
// a 24rem cap, then scrolls. `resize-y` leaves a grip to set the height by hand;
// `grip={false}` hides it for document-like fields, but only where `field-sizing` is
// supported, so a field never clips without a way to read it.
// On touch `sm` is one row of 44px (by its padding, so a taller minimum stays) at 16px, as Input.
// Guard: field-affordance.test.tsx.
const textareaVariants = cva(
  "flex w-full rounded-lg border border-input bg-background ring-offset-background placeholder:text-placeholder hover:border-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-destructive aria-[invalid=true]:focus-visible:ring-2 disabled:bg-muted disabled:text-muted-foreground disabled:hover:border-input field-sizing-content max-h-[24rem] overflow-y-auto",
  {
    variants: {
      size: {
        default: "min-h-[3.625rem] px-3 py-2 text-sm",
        sm: "min-h-8 px-2.5 py-1 text-[13px] md:text-[13px] [@media(pointer:coarse)]:py-2.5 [@media(pointer:coarse)]:text-base",
      },
      grip: {
        true: "resize-y",
        false: "resize-y supports-[field-sizing:content]:resize-none",
      },
    },
    defaultVariants: {size: "default", grip: true},
  },
);

type TextareaProps = React.TextareaHTMLAttributes<HTMLTextAreaElement> & VariantProps<typeof textareaVariants>;

const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(({ className, size, grip, ...props }, ref) => {
  return <textarea className={cn(textareaVariants({ size, grip }), className)} ref={ref} {...props} />;
});
Textarea.displayName = "Textarea";

export { Textarea };
