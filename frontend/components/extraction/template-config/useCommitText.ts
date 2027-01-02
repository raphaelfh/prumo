import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';

import {useTypedCell} from './useTypedCell';

type TextElement = HTMLInputElement | HTMLTextAreaElement;

/**
 * A text control of the details pane that saves when it is left.
 *
 * It shows `value` until the person types, then what they typed, so a list
 * read again in the middle of a sentence never takes the sentence away.
 * Leaving it (blur, Enter on one line, or the pane closing under it) commits
 * the trimmed text when it differs; a `required` control left empty goes back.
 */
export function useCommitText(
  value: string,
  onCommit: (next: string) => void,
  {required = false}: {required?: boolean} = {},
) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const next = draft.trim();
    if (next !== value.trim() && !(required && next === '')) onCommit(next);
  };

  const latest = useRef(commit);
  useEffect(() => {
    latest.current = commit;
  });
  // A control taken off the page while focused gets no blur event.
  useEffect(() => () => latest.current(), []);

  const {onBlur} = useTypedCell(draft !== null && draft.trim() !== value.trim(), commit, {savedOnExit: true});

  return {
    value: draft ?? value,
    onChange: (event: ChangeEvent<TextElement>) => setDraft(event.target.value),
    onBlur,
    onKeyDown: (event: KeyboardEvent<TextElement>) => {
      if (
        event.key === 'Enter' &&
        event.currentTarget instanceof HTMLInputElement &&
        !event.nativeEvent.isComposing
      ) {
        event.preventDefault();
        event.currentTarget.blur();
      }
    },
  };
}
