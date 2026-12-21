import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '@/lib/utils';

const headerShellVariants = cva(
  // Declares its OWN container so every responsive child keys off the header's
  // width (works identically whether or not the app sidebar is open).
  '@container/headerbar w-full border-b border-border/40 frosted-header transition-shadow duration-150 motion-reduce:transition-none',
  {
    variants: {
      position: {
        sticky: 'sticky top-0 z-header',
        relative: 'relative z-header',
      },
      lifted: {
        true: 'shadow-elev-header',
        false: '',
      },
    },
    defaultVariants: { position: 'sticky', lifted: false },
  },
);

export interface HeaderShellProps
  extends React.HTMLAttributes<HTMLElement>,
    VariantProps<typeof headerShellVariants> {
  /**
   * Below 40rem the bar wraps into two rows (identity + pager, then the
   * controls) instead of clipping: a 360px phone cannot hold a dozen 44px
   * targets on one line. Wide bars are untouched.
   */
  stack?: boolean;
}

export const HeaderShell = React.forwardRef<HTMLElement, HeaderShellProps>(
  ({ className, position, lifted, stack, children, ...props }, ref) => (
    <header ref={ref} className={cn(headerShellVariants({ position, lifted }), className)} {...props}>
      <div
        className={cn(
          'flex items-center gap-2 px-3 @[48rem]/headerbar:gap-4 @[48rem]/headerbar:px-6',
          stack ? 'min-h-12 flex-wrap py-0.5 @[40rem]/headerbar:h-12 @[40rem]/headerbar:flex-nowrap @[40rem]/headerbar:py-0' : 'h-12',
        )}
      >
        {children}
      </div>
    </header>
  ),
);
HeaderShell.displayName = 'HeaderShell';
