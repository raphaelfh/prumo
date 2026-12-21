/**
 * PageHeader - Standard header for internal pages.
 *
 * Usage:
 * <PageHeader
 *   title="Project Articles"
 *   description="125 articles for review"
 *   actions={<Button>Add Article</Button>}
 * />
 *
 * The bar is a container (`@container/pageheader`). Action labels fold to
 * `sr-only` on a narrow bar (the icon stays and `title` carries the hover
 * text) before anything can clip; the primary action is `shrink-0` so it is
 * the last thing to give way. Never `hidden`.
 */

import React from 'react';
import {cn} from '@/lib/utils';

interface PageHeaderProps {
    title?: string;
  description?: string;
    /** Content on the left (e.g. Back button) */
    leading?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
}

export function PageHeader({title, description, leading, actions, className}: PageHeaderProps) {
    // A bar with nothing in it is a reserved band of dead space; below `lg` it takes no height
    // (mobile-first: hidden, then flex from `lg`).
    const empty = !title && !description && !leading && !actions;
    // An actions-only bar (icon buttons floating right) is not a header on a phone: it drops its
    // fixed height and rule and hugs the buttons; from `lg` it is the standard 48px bar again.
    const actionsOnly = !title && !description && !leading && !!actions;
  return (
      <div
          data-slot="page-header"
          className={cn(
              '@container/pageheader items-center justify-between bg-background/80 backdrop-blur-md px-6 shrink-0 lg:h-12 lg:border-b lg:border-border/40',
              actionsOnly ? 'h-auto py-0.5' : 'h-12 border-b border-border/40',
              empty ? 'hidden lg:flex' : 'flex',
              className
          )}
      >
          <div className="flex items-center gap-4 flex-1 min-w-0">
              {leading && <div className="shrink-0">{leading}</div>}
              <div className="flex items-baseline gap-3 min-w-0">
                  {title && (
                      <span className="text-[13px] font-medium text-foreground truncate">{title}</span>
                  )}
                  {description && (
                      <span className="text-[12px] text-muted-foreground truncate">{description}</span>
                  )}
              </div>
          </div>
          {actions && (
              <div className="flex items-center gap-2 shrink-0">
                  {actions}
              </div>
          )}
    </div>
  );
}

