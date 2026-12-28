import type {ReactNode} from 'react';

import {COARSE_HIT} from '@/components/ui/touch';
import {cn} from '@/lib/utils';

// At least 24px tall, and 44px to a finger.
const LINK_CLASS =
  'relative inline-flex min-h-6 items-center rounded-sm text-foreground underline-offset-2 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

/** A record's identifier, linked where it has a page. */
export function RecordLink({href, children}: {href: string | null; children: ReactNode}) {
  if (!href) return children;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={cn(LINK_CLASS, COARSE_HIT)}>
      {children}
    </a>
  );
}
