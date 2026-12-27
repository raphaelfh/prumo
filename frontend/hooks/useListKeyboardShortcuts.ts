import {useEffect} from 'react';
import {useViewActive} from '@/contexts/ViewActiveContext';
import {prefixBefore} from '@/hooks/useKeyboardShortcuts';
import {singleKeysOn} from '@/lib/singleKeys';

export interface UseListKeyboardShortcutsOptions {
    searchInputRef: React.RefObject<HTMLInputElement | null>;
    setFilterPopoverOpen: (open: boolean | ((prev: boolean) => boolean)) => void;
    filterPopoverOpen: boolean;
    deselectAll?: () => void;
    selectedCount?: number;
    hasActiveFilters?: boolean;
    selectAll?: () => void;
    selectFiltered?: () => void;
    /** False registers no listener (a host shell owns the keys), and neither does a hidden view. Default true. */
    enabled?: boolean;
}

/**
 * List toolbar keyboard shortcuts: ⌘F/Ctrl+F focus search, F toggle filter,
 * Escape close popover then clear selection, ⌘A select all visible. F waits as
 * every single key does: not after `G`, nor while single keys are off.
 * Only handles when focus is not in input/textarea.
 */
export function useListKeyboardShortcuts({
                                             searchInputRef,
                                             setFilterPopoverOpen,
                                             filterPopoverOpen,
                                             deselectAll,
                                             selectedCount = 0,
                                             hasActiveFilters = false,
                                             selectAll,
                                             selectFiltered,
                                             enabled = true,
                                         }: UseListKeyboardShortcutsOptions) {
    const active = useViewActive();
    const listening = enabled && active;
    useEffect(() => {
        if (!listening) return;
        const handleKeyDown = (e: KeyboardEvent) => {
            const prefix = prefixBefore(e);
            const target = e.target as HTMLElement;
            const inInput =
                target.tagName === 'INPUT' ||
                target.tagName === 'TEXTAREA' ||
                target.isContentEditable;

            if ((e.metaKey || e.ctrlKey) && e.key === 'f') {
                e.preventDefault();
                searchInputRef.current?.focus();
                return;
            }
            if (
                e.key === 'f' &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.altKey &&
                !inInput &&
                prefix === null &&
                singleKeysOn()
            ) {
                e.preventDefault();
                setFilterPopoverOpen((prev) => !prev);
                return;
            }
            if (e.key === 'Escape') {
                // ListDetailSplitShell's capture-phase Escape chain already
                // undid one step on this press (and marked it handled).
                if (e.defaultPrevented) return;
                if (filterPopoverOpen) {
                    e.preventDefault();
                    setFilterPopoverOpen(false);
                    return;
                }
                if (selectedCount > 0 && deselectAll) {
                    e.preventDefault();
                    deselectAll();
                    return;
                }
                return;
            }
            if (
                (e.metaKey || e.ctrlKey) &&
                e.key === 'a' &&
                !inInput &&
                selectAll &&
                selectFiltered
            ) {
                e.preventDefault();
                if (hasActiveFilters) {
                    selectFiltered();
                } else {
                    selectAll();
                }
                return;
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [
        listening,
        searchInputRef,
        setFilterPopoverOpen,
        filterPopoverOpen,
        deselectAll,
        selectedCount,
        hasActiveFilters,
        selectAll,
        selectFiltered,
    ]);
}
