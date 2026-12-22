import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {fieldId, PROTOCOL_FIELDS, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {scrollIntoPane} from '@/lib/runs/paneScroll';

/** Asked of the sections: open whatever hides this field ("More details"). */
export const REVEAL_FIELD = 'protocol:reveal-field';

const ALL = Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[];
/** A closed section needs a render before its field exists; a few frames are plenty. */
const FRAMES_TO_WAIT = 5;

function arrive(key: ProtocolFieldKey, framesLeft: number): void {
  const field = document.getElementById(fieldId(key));
  if (field) {
    scrollIntoPane(field, 'center');
    field.focus({preventScroll: true});
    return;
  }
  if (framesLeft > 0) requestAnimationFrame(() => arrive(key, framesLeft - 1));
}

/** Brings a field into view, in the pane that scrolls, and puts the cursor in it. A field behind "More details" opens it first. */
export function useGoToField(): (key: ProtocolFieldKey) => void {
  return (key) => {
    if (!document.getElementById(fieldId(key))) window.dispatchEvent(new CustomEvent(REVEAL_FIELD, {detail: key}));
    arrive(key, FRAMES_TO_WAIT);
  };
}

/** The first field the form has an error on, as the form has it now (`formState.errors` is the last render's copy). */
export function firstErrorKey(doc: ProtocolDocumentApi): ProtocolFieldKey | undefined {
  return ALL.find((key) => doc.form.getFieldState(key).error);
}

/** Goes to the first field with an error; false when the form has none to go to. */
export function useGoToFirstError(doc: ProtocolDocumentApi): () => boolean {
  const goTo = useGoToField();
  return () => {
    const first = firstErrorKey(doc);
    if (first) goTo(first);
    return first !== undefined;
  };
}
