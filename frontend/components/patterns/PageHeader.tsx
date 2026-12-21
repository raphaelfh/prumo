/**
 * PageHeader - the one-line bar under the top bar that says what the open section is.
 *
 * Actions do not live here: a page puts them in the top bar's slot
 * (`useSetHeaderActions`), so no bar is reserved for a button that may not exist.
 */

import {cn} from '@/lib/utils';

interface PageHeaderProps {
    description: string;
    className?: string;
}

export function PageHeader({description, className}: PageHeaderProps) {
    return (
        <div
            data-slot="page-header"
            className={cn(
                'flex h-12 shrink-0 items-center border-b border-border/40 bg-background/80 px-6 backdrop-blur-md',
                className
            )}
        >
            <span className="truncate text-[12px] text-muted-foreground">{description}</span>
        </div>
    );
}
