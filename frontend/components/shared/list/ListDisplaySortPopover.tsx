import {Button} from '@/components/ui/button';
import * as React from 'react';
import {IconButton} from '@/components/patterns/IconButton';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {ChevronDown, ChevronsUpDown, ChevronUp, LayoutGrid, SlidersHorizontal} from 'lucide-react';
import {t} from '@/lib/copy';

interface SortOption {
    value: string;
    label: string;
    disabled?: boolean;
}

interface DisplayColumnOption {
    key: string;
    label: string;
    disabled?: boolean;
}

export interface ListDisplaySortPopoverProps {
    /** Sort section */
    sortOptions: SortOption[];
    sortField: string;
    sortDirection: 'asc' | 'desc';
    onSortFieldChange: (value: string) => void;
    onSortDirectionChange: () => void;
    orderLabel: string;
    /** Display section (optional). If omitted or empty, only sort is shown. */
    columns?: DisplayColumnOption[];
    visibleKeys?: Record<string, boolean>;
    onToggleColumn?: (key: string) => void;
    /** Required whenever `columns` is passed — matches `tooltipLabel`/`ariaLabel`: no hardcoded English default. */
    displayPropertiesLabel?: string;
    /** Trigger / i18n */
    tooltipLabel: string;
    ariaLabel: string;
}

export function ListDisplaySortPopover({
                                           sortOptions,
                                           sortField,
                                           sortDirection,
                                           onSortFieldChange,
                                           onSortDirectionChange,
                                           orderLabel,
                                           columns,
                                           visibleKeys = {},
                                           onToggleColumn,
                                           displayPropertiesLabel,
                                           tooltipLabel,
                                           ariaLabel,
                                       }: ListDisplaySortPopoverProps) {
    const [open, setOpen] = React.useState(false);
    const showDisplaySection = Array.isArray(columns) && columns.length > 0 && onToggleColumn;

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <IconButton
                    label={ariaLabel}
                    tooltip={tooltipLabel}
                    side="bottom"
                    icon={<SlidersHorizontal />}
                />
            </PopoverTrigger>
            <PopoverContent className="w-72 p-0 border-border/50 shadow-elev-popover" align="end">
                <div className="p-3 space-y-4">
                    <div className="space-y-2">
                        <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                            <ChevronsUpDown className="h-3.5 w-3.5"/>
                            {orderLabel}
                        </p>
                        <div className="flex gap-2 items-center">
                            <Select value={sortField} onValueChange={onSortFieldChange}>
                                <SelectTrigger className="h-8 text-[13px] flex-1">
                                    <SelectValue/>
                                </SelectTrigger>
                                <SelectContent>
                                    {sortOptions.map((opt) => (
                                        <SelectItem key={opt.value} value={opt.value} disabled={opt.disabled}>
                                            {opt.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            <IconButton
                                label={t('shared', 'listToggleSortDirection')}
                                variant="outline"
                                onClick={onSortDirectionChange}
                                icon={sortDirection === 'asc' ? <ChevronUp /> : <ChevronDown />}
                            />
                        </div>
                    </div>
                    {showDisplaySection && (
                        <div className="space-y-2">
                            <p className="text-[11px] font-semibold text-muted-foreground uppercase tracking-wider flex items-center gap-1.5">
                                <LayoutGrid className="h-3.5 w-3.5"/>
                                {displayPropertiesLabel}
                            </p>
                            <div className="flex flex-wrap gap-1.5">
                                {columns!.map(({key, label, disabled}) => (
                                    <Button
                                        key={key}
                                        type="button"
                                        size="xs"
                                        variant={visibleKeys[key] ? 'secondary' : 'outline'}
                                        aria-pressed={!!visibleKeys[key]}
                                        disabled={disabled}
                                        onClick={() => !disabled && onToggleColumn?.(key)}
                                    >
                                        {label}
                                    </Button>
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            </PopoverContent>
        </Popover>
    );
}
