import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef} from 'react';
import {useLocation, useNavigate} from 'react-router';

import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {strategyQueryOptions, strategyView} from '@/hooks/search/useStrategyRead';
import {firstBlank} from '@/lib/protocol/blanks';
import {fieldId, PROTOCOL_KEYS, readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fieldTarget} from '@/lib/protocol/fieldTarget';
import {editsIn} from '@/lib/protocol/ledger';
import {searchViewLink, VIEW_PARAM, viewOf} from '@/lib/protocol/view';
import {scrollIntoPane} from '@/lib/runs/paneScroll';
import {strategySessionOf} from '@/stores/strategyDrafts';

/**
 * Asked of the document: open whatever hides this field, "More details" or another tab of the strategy.
 * Who will draw another element for it says so by `preventDefault`.
 */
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

/** `leaving`: the element that has the field's id now and is about to give way to another. */
function arrive(key: ProtocolFieldKey, onBoard: boolean, framesLeft: number, select?: Selection, leaving: HTMLElement | null = null): void {
  const field = document.getElementById(fieldId(key));
  if (!field || field === leaving) {
    if (framesLeft > 0) requestAnimationFrame(() => arrive(key, onBoard, framesLeft - 1, select, leaving));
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

/** Puts the cursor in a field of the document on screen. What hides it, "More details" or another tab, opens first. */
export function arriveInDocument(key: ProtocolFieldKey, select?: Selection): void {
  const stays = window.dispatchEvent(new CustomEvent(REVEAL_FIELD, {detail: key, cancelable: true}));
  arrive(key, false, FRAMES_TO_WAIT, select, stays ? null : document.getElementById(fieldId(key)));
}

/** Counts the requests of the whole page, which come from several places: only the last one may move the person. */
const requests = {count: 0};
const newRequest = (): number => (requests.count += 1);

/**
 * Brings a field into view and puts the cursor in it, where `fieldTarget` says it is. In another view it
 * is handed over through the history entry, by its key alone: `ProtocolBody` takes it for the document,
 * `ProtocolSearchView` for Search and its panel. `select` is applied after the focus, and scrolled to
 * inside a long text area; it does not go along to another view. Without one, the first blank of a
 * starting text that is still in the field is selected.
 */
export function useGoToField(doc: ProtocolDocumentApi): (key: ProtocolFieldKey, select?: Selection) => void {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  // Counts the times this place was left: another address, or gone from the page.
  const left = useRef(0);
  useEffect(
    () => () => {
      left.current += 1;
    },
    [location.pathname, location.search],
  );

  return (key, asked) => {
    const request = newRequest();
    const {form, ledger, projectId} = doc;
    const select = asked ?? firstBlank(readValue(form.getValues(), key));
    const params = new URLSearchParams(location.search);
    const view = viewOf(params);
    const typedOrRefused =
      key in editsIn(form.getValues(), ledger) || form.getFieldState(key).error !== undefined;

    const go = (hasStrategy: boolean) => {
      const target = fieldTarget(key, {view, typedOrRefused, hasStrategy});
      if (target === 'here') arrive(key, true, FRAMES_TO_WAIT, select);
      else if (target !== 'document') void navigate(searchViewLink(projectId), {state: {goToField: key}});
      else if (view === 'document') arriveInDocument(key, select);
      else {
        params.delete(VIEW_PARAM);
        params.delete('section');
        // An entry of its own: Back returns to the view left.
        void navigate({search: params.toString()}, {state: {goToField: key}});
      }
    };
    if (key !== 'search_strategy' || typedOrRefused) return go(false);

    // Not read yet is not the same as none: only an answer says which. The person may have moved on by then.
    const leftBefore = left.current;
    const answer = (hasStrategy: boolean) => {
      if (request === requests.count && left.current === leftBefore) go(hasStrategy);
    };
    void queryClient.ensureQueryData(strategyQueryOptions(queryClient, projectId)).then(
      (page) => answer(strategyView(strategySessionOf(projectId), page.strategy).document !== null),
      () => answer(false),
    );
  };
}

/** The first of `keys` the form has an error on, as the form has it now (`formState.errors` is the last render's copy). */
export function firstErrorKey(doc: ProtocolDocumentApi, keys = PROTOCOL_KEYS): ProtocolFieldKey | undefined {
  return keys.find((key) => doc.form.getFieldState(key).error);
}

/** Goes to the first of `keys` with an error; false when none of them has one. */
export function useGoToFirstError(doc: ProtocolDocumentApi, keys = PROTOCOL_KEYS): () => boolean {
  const goTo = useGoToField(doc);
  return () => {
    const first = firstErrorKey(doc, keys);
    if (first) goTo(first);
    return first !== undefined;
  };
}
