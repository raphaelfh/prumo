import * as React from "react";
import {cva, type VariantProps} from "class-variance-authority";

import {cn} from "@/lib/utils";

// One field look (frontend-ux § Forms and fields): a resting 1px boundary in
// the `--input` token (>= 3:1 on every surface, tokens.contrast.test.ts) on
// `bg-background`, an 8px radius (`rounded-lg`), a stronger border on hover,
// the 2px ring on focus-visible, a destructive border when invalid and a muted
// fill when disabled. `size` only trades height and type: `sm` is the compact
// 13px field for settings and protocol forms. `md:text-[13px]` is load-bearing:
// the default size's `md:text-sm` would otherwise win from 768px up.
// On touch every size is 44px high and 16px, whatever the caller's own classes say:
// an iPhone zooms the page to a smaller box.
// Guard: field-affordance.test.tsx.
const inputVariants = cva(
  "flex w-full min-w-0 rounded-lg border border-input bg-background ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground placeholder:text-placeholder hover:border-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 aria-[invalid=true]:border-destructive aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-destructive aria-[invalid=true]:focus-visible:ring-2 disabled:bg-muted disabled:text-muted-foreground disabled:hover:border-input [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:text-base",
  {
    variants: {
      size: {
        default: "h-10 px-3 py-2 text-base md:text-sm",
        sm: "h-8 px-2.5 py-1 text-[13px] md:text-[13px]",
      },
    },
    defaultVariants: {size: "default"},
  },
);

type InputProps = Omit<React.ComponentProps<"input">, "size"> & VariantProps<typeof inputVariants>;

const Input = React.forwardRef<HTMLInputElement, InputProps>(({ className, type, size, ...props }, ref) => {
  return <input type={type} className={cn(inputVariants({ size }), className)} ref={ref} {...props} />;
});
Input.displayName = "Input";

export { Input };
