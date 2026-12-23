import {useState, type FocusEvent} from 'react';

import {listItems} from '@/lib/protocol/fields';

/** `at`: how many items stand before the text in the list; null while the text is not in it. */
interface Draft {
  text: string;
  at: number | null;
}

const NOTHING: Draft = {text: '', at: null};

export interface ListDraft {
  /** The list without the text being typed. */
  rows: string[];
  setRows(rows: string[]): void;
  /** What the add field shows. */
  text: string;
  type(text: string): void;
  /** Enter: the text becomes a row and the field is empty again. */
  add(): void;
  /** The field lost focus: the text becomes a row. False when only the leave question took the focus, and will give it back. */
  leave(event: FocusEvent): boolean;
}

/**
 * The text typed into a list's add field. From its first character it is the last item of the value
 * itself, so it is an unsaved edit like any other; it is only drawn apart from the rows. Whether it is
 * still there is read from the value, never assumed: a Discard or a Load latest takes it out, and the
 * item that is then last must not be mistaken for it. `unique`: a text the list already holds stays
 * out of it.
 */
export function useListDraft(value: string[], setValue: (value: string[]) => void, {unique = false} = {}): ListDraft {
  const [draft, setDraft] = useState<Draft>(NOTHING);
  const joined =
    draft.at !== null && value.at(-1)?.trim() === draft.text.trim() && listItems(value).length === draft.at + 1;
  const rows = joined ? value.slice(0, -1) : value;
  const text = joined || draft.at === null ? draft.text : '';

  const put = (nextRows: string[], nextText: string) => {
    const item = nextText.trim();
    const before = listItems(nextRows);
    const joins = item !== '' && !(unique && before.includes(item));
    setDraft({text: nextText, at: joins ? before.length : null});
    if (joins) setValue([...nextRows, nextText]);
    else if (joined || nextRows !== rows) setValue(nextRows);
  };
  const add = () => {
    if (joined) setValue([...rows, text.trim()]);
    setDraft(NOTHING);
  };

  return {
    rows,
    setRows: (next) => put(next, text),
    text,
    type: (next) => put(rows, next),
    add,
    leave: (event) => {
      if (event.relatedTarget?.closest('[role="alertdialog"]')) return false;
      add();
      return true;
    },
  };
}
