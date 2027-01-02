import {useState} from 'react';

import type {InspectorFocusTarget} from './TemplateInspectorFieldPane';

/** What a link from elsewhere on the page, or from another view, opens here. */
export type TemplateFocusTarget =
  /** The form itself: its general AI instruction. */
  | {kind: 'template'}
  /** One question's details, with the cursor on `group` when given. */
  | {kind: 'field'; fieldId: string; group?: InspectorFocusTarget}
  /** One section's details. */
  | {kind: 'section'; sectionId: string}
  /** The number questions alone, ready to be given a place in the analysis. */
  | {kind: 'numbers'};

/** A new `seq` asks again, so the same link works twice. 0: nothing was asked. */
export interface TemplateFocusRequest {
  seq: number;
  target: TemplateFocusTarget;
}

export const NO_FOCUS_REQUEST: TemplateFocusRequest = {seq: 0, target: {kind: 'template'}};

/**
 * Runs `onFocus` once per new request, one waiting at mount included.
 *
 * Compared during render, never in an effect and never through a ref: a
 * guarded render-phase update re-renders the calling component before commit.
 * `onFocus` may call that component's own setters; its identity is irrelevant,
 * so a fresh callback on every render cannot loop.
 */
export function useTemplateFocus(
  request: TemplateFocusRequest,
  onFocus: (target: TemplateFocusTarget) => void,
): void {
  const [handledSeq, setHandledSeq] = useState(0);
  if (request.seq !== handledSeq) {
    setHandledSeq(request.seq);
    onFocus(request.target);
  }
}
