/**
 * Draft input + add control + the added items as chips, each removable. One bordered field (the
 * standard compact Input) with the add IconButton INSIDE it at the right. The caller holds the text
 * being typed. The protocol page is its user.
 *
 * Read-only (`disabled`) there is no input to label: the chips are a list named by `labelledBy`.
 */

import * as React from 'react';
import {Plus, X} from 'lucide-react';

import {IconButton} from '@/components/patterns/IconButton';
import {Input} from '@/components/ui/input';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

export interface TagInputProps {
    items: string[];
    /** The text in the draft input: the caller holds it, so it is part of its unsaved work. */
    text: string;
    onTextChange: (text: string) => void;
    /** Enter or the add control: the text becomes an item. */
    onAdd: () => void;
    /** The draft input lost focus. */
    onBlur?: (event: React.FocusEvent) => void;
    onRemove: (index: number) => void;
    placeholder?: string;
    className?: string;
    /** The draft input's id, so a label can point at it. */
    id?: string;
    /** The draft input's description ids. */
    'aria-describedby'?: string;
    /** Names the add control, e.g. "Add to Inclusion criteria" (common.addToLabel). */
    addLabel: string;
    /** Renders items read-only: hides the draft input and remove buttons. */
    disabled?: boolean;
    /** The id of the element that names the chip list when it is read-only (there is no input to label). */
    labelledBy?: string;
    /** Read-only and empty: what the list says instead of nothing. */
    emptyText?: string;
}

export function TagInput({
    items,
    text,
    onTextChange,
    onAdd,
    onBlur,
    onRemove,
    placeholder = t('common', 'addItemPlaceholder'),
    className,
    id,
    'aria-describedby': ariaDescribedBy,
    addLabel,
    disabled = false,
    labelledBy,
    emptyText,
}: TagInputProps) {
    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            onAdd();
        }
    };

    const draft = disabled ? null : (
        <div className="relative">
            <Input
                id={id}
                aria-describedby={ariaDescribedBy}
                size="sm"
                className="pr-8"
                placeholder={placeholder}
                value={text}
                onChange={(e) => onTextChange(e.target.value)}
                onKeyDown={handleKeyDown}
                onBlur={onBlur}
            />
            <IconButton
                label={addLabel}
                size="icon-xs"
                icon={<Plus strokeWidth={1.5}/>}
                onClick={onAdd}
                className="absolute right-1 top-1/2 -translate-y-1/2"
            />
        </div>
    );

    return (
        <div className={cn('space-y-2', className)}>
            {draft}
            {disabled && items.length === 0 && emptyText && (
                <p id={id} tabIndex={-1} className="text-[13px] text-muted-foreground outline-hidden">
                    {emptyText}
                </p>
            )}
            {items.length > 0 && (
                <ul
                    id={disabled ? id : undefined}
                    tabIndex={disabled ? -1 : undefined}
                    aria-labelledby={disabled ? labelledBy : undefined}
                    className="flex flex-wrap gap-2 outline-hidden"
                >
                    {items.map((item, index) => (
                        <li
                            key={`${item}-${index}`}
                            className="inline-flex items-center gap-1.5 rounded-md bg-muted/50 py-1 pl-2.5 pr-1.5 text-[13px] text-foreground"
                        >
                            {item}
                            {!disabled && (
                                <IconButton
                                    label={t('common', 'remove')}
                                    size="icon-xs"
                                    onClick={() => onRemove(index)}
                                    icon={<X strokeWidth={1.5}/>}
                                />
                            )}
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
}
