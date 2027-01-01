import * as React from 'react';
import {Input} from '@/components/ui/input';
import {KbdBadge, type KbdKey} from '@/components/ui/kbd-badge';
import {Search} from 'lucide-react';
import {cn} from '@/lib/utils';

interface ListToolbarSearchProps {
    ref?: React.RefObject<HTMLInputElement | null>;
    placeholder: string;
    value: string;
    onChange: (value: string) => void;
    onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
    /** KbdBadge keys that bring the focus here, where the screen binds them. Shown until there is a text. */
    shortcut?: readonly KbdKey[];
    /** Merged over the wrapper's default sizing (full width below `md`). */
    className?: string;
}

export const ListToolbarSearch = React.forwardRef<
    HTMLInputElement,
    ListToolbarSearchProps
>(function ListToolbarSearch({placeholder, value, onChange, onKeyDown, shortcut, className}, ref) {
    return (
        <div className={cn('w-full md:flex-1 md:min-w-[200px] group', className)}>
            <div className="relative">
                <Search
                    className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground transition-colors group-focus-within:text-foreground"/>
                <Input
                    ref={ref}
                    placeholder={placeholder}
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                    onKeyDown={onKeyDown}
                    size="sm"
                    className={cn('pl-8', shortcut && 'pr-12')}
                />
                {shortcut && value === '' && (
                    <KbdBadge keys={[...shortcut]} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2"/>
                )}
            </div>
        </div>
    );
});
