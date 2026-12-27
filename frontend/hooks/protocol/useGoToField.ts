import {useLocation, useNavigate} from 'react-router';

import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {fieldId, PROTOCOL_KEYS, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {VIEW_PARAM, viewOf} from '@/lib/protocol/view';
import {scrollIntoPane} from '@/lib/runs/paneScroll';

/** Asked of the sections: open whatever hides this field ("More details"). */
export const REVEAL_FIELD = 'protocol:reveal-field';

/** A closed section needs a render before its field exists; a few frames are plenty. */
const FRAMES_TO_WAIT = 5;

/** Where to put the cursor, or what to select, in a field arrived at. */
type Selection = [start: number, end: number];

/**
 * A browser does not scroll a text area to a selection set from script, so a long one would stay
 * where it was. A copy holding the text up to the selection's end measures how far down that is.
 */
function revealSelection(area: HTMLTextAreaElement): void {
  if (area.scrollHeight <= area.clientHeight) return;
  const copy = area.cloneNode() as HTMLTextAreaElement;
  copy.removeAttribute('id');
  copy.value = area.value.slice(0, area.selectionEnd);
  Object.assign(copy.style, {position: 'absolute', visibility: 'hidden', height: '0', minHeight: '0', width: `${area.offsetWidth}px`});
  area.after(copy);
  const end = copy.scrollHeight;
  copy.remove();
  // In the middle, so the text around it is read with it.
  area.scrollTop = end - area.clientHeight / 2;
}

function arrive(key: ProtocolFieldKey, onBoard: boolean, framesLeft: number, select?: Selection): void {
  const field = document.getElementById(fieldId(key));
  if (!field) {
    if (framesLeft > 0) requestAnimationFrame(() => arrive(key, onBoard, framesLeft - 1, select));
    return;
  }
  if (onBoard) {
    // The board's pane scrolls both ways: the browser's own focus brings the field in.
    field.focus();
  } else {
    scrollIntoPane(field, 'center');
    field.focus({preventScroll: true});
  }
  if (select && field instanceof HTMLTextAreaElement) {
    field.setSelectionRange(...select);
    revealSelection(field);
  }
}

/**
 * Brings a field into view, in the pane that scrolls, and puts the cursor in it. A field behind "More
 * details" opens it first. A field the board or the Search view does not draw opens the document, which is handed the
 * field through the history entry (`ProtocolBody` takes it from there). `select` is applied after the
 * focus, and scrolled to inside a long text area.
 */
export function useGoToField(): (key: ProtocolFieldKey, select?: Selection) => void {
  const location = useLocation();
  const navigate = useNavigate();
  return (key, select) => {
    const params = new URLSearchParams(location.search);
    const view = viewOf(params);
    if (!document.getElementById(fieldId(key))) {
      if (view !== 'document') {
        params.delete(VIEW_PARAM);
        params.delete('section');
        // An entry of its own: Back returns to the view left.
        navigate({search: params.toString()}, {state: {goToField: key}});
        return;
      }
      window.dispatchEvent(new CustomEvent(REVEAL_FIELD, {detail: key}));
    }
    arrive(key, view === 'board', FRAMES_TO_WAIT, select);
  };
}

/** The first field the form has an error on, as the form has it now (`formState.errors` is the last render's copy). */
export function firstErrorKey(doc: ProtocolDocumentApi): ProtocolFieldKey | undefined {
  return PROTOCOL_KEYS.find((key) => doc.form.getFieldState(key).error);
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
