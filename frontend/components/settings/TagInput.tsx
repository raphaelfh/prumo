/**
 * Draft input + add control (text left in it is added when the field is left) + the added items, each removable. Shared by
 * AdvancedSettingsSection and PICOTSItemEditor. One bordered field (the
 * standard compact Input) with the add IconButton INSIDE it at the right;
 * list items and chips keep their theme-token tints with `text-foreground`.
 */

import * as React from 'react';
import {Plus, X} from 'lucide-react';

import {IconButton} from '@/components/patterns/IconButton';
import {Input} from '@/components/ui/input';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

type TagInputVariant = 'badge' | 'list';

export interface TagInputProps {
    items: string[];
    onAdd: (value: string) => void;
    onRemove: (index: number) => void;
    placeholder?: string;
    variant?: TagInputVariant;
    /** List style: 'green' for inclusion, 'red' for exclusion, 'neutral' default */
    listVariant?: 'neutral' | 'green' | 'red';
    className?: string;
    /** The draft input's id, so a SettingsRow label can point at it. */
    id?: string;
    /** The draft input's description ids (SettingsRow's render-prop `describedBy`). */
    'aria-describedby'?: string;
    /** Names the add control, e.g. "Add to Inclusion criteria" (common.addToLabel). */
    addLabel: string;
    /** Renders items read-only: hides the draft input and remove buttons. */
    disabled?: boolean;
    /** The id of the element that names the chip list when it is read-only (there is no input to label). */
    labelledBy?: string;
}

const LIST_ITEM_TINT = {
    neutral: 'bg-muted/50',
    green: 'bg-success/10',
    red: 'bg-destructive/10',
} as const;

export function TagInput({
    items,
    onAdd,
    onRemove,
    placeholder = t('common', 'addItemPlaceholder'),
    variant = 'badge',
    listVariant = 'neutral',
    className,
    id,
    'aria-describedby': ariaDescribedBy,
    addLabel,
    disabled = false,
    labelledBy,
}: TagInputProps) {
    const [value, setValue] = React.useState('');

    const handleAdd = () => {
        const trimmed = value.trim();
        if (trimmed) {
            onAdd(trimmed);
            setValue('');
        }
    };

    const handleKeyDown = (e: React.KeyboardEvent) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            handleAdd();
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
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onKeyDown={handleKeyDown}
                onBlur={handleAdd}
            />
            <IconButton
                label={addLabel}
                size="icon-xs"
                icon={<Plus strokeWidth={1.5}/>}
                onClick={handleAdd}
                className="absolute right-1 top-1/2 -translate-y-1/2"
            />
        </div>
    );

    if (variant === 'badge') {
        return (
            <div className={cn('space-y-2', className)}>
                {draft}
                {items.length > 0 && (
                    <ul aria-labelledby={disabled ? labelledBy : undefined} className="flex flex-wrap gap-2">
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

    return (
        <div className={cn('space-y-1.5', className)}>
            {draft}
            {items.length > 0 && (
                <ul className="space-y-1">
                    {items.map((item, index) => (
                        <li
                            key={`${item}-${index}`}
                            className={cn('flex items-center gap-2 rounded-md py-0.5 pl-2 pr-0.5 text-[13px] text-foreground', LIST_ITEM_TINT[listVariant])}
                        >
                            <span className="min-w-0 flex-1 break-words text-foreground">{item}</span>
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
