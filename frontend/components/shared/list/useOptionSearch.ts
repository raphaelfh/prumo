/** The open list of a filter field's options and the text that narrows it: the caller's when it holds them, else the field's own. */
import {useState} from 'react';

export interface HeldOptionSearch {
    /** Null while the list is closed. */
    text: string | null;
    onChange: (text: string | null) => void;
}

export function useOptionSearch(held?: HeldOptionSearch) {
    const [own, setOwn] = useState<string | null>(null);
    const text = held ? held.text : own;
    const set = held ? held.onChange : setOwn;
    return {
        open: text !== null,
        query: text ?? '',
        setQuery: (next: string) => set(next),
        onOpenChange: (open: boolean) => set(open ? '' : null),
    };
}
