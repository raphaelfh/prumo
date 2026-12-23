import {useEffect, useState} from 'react';
import {useLocation, useNavigate, useSearchParams} from 'react-router';

import {getSectionViews, viewFromUrl} from '@/components/layout/sectionViews';
import {ProtocolBoard} from '@/components/protocol/ProtocolBoard';
import {ProtocolDocument} from '@/components/protocol/ProtocolDocument';
import {ProtocolStartBox} from '@/components/protocol/ProtocolStartBox';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {isStarting, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {isFieldKey} from '@/lib/protocol/fields';

/**
 * The start box while a manager has nothing written, otherwise the view the URL names: the document or
 * the board. A reader who cannot edit gets the empty view: a box to type in would promise what they
 * cannot do.
 */
export function ProtocolBody({doc}: {doc: ProtocolDocumentApi}) {
  const showStart = useProtocolFact(doc, isStarting) && doc.ledger.read.can_edit;
  const goTo = useGoToField();
  // "Fill it in myself" opens the document: the review question is where the person goes next.
  const [wasShowingStart, setWasShowingStart] = useState(showStart);
  const [focusRequests, setFocusRequests] = useState(0);
  if (showStart !== wasShowingStart) {
    setWasShowingStart(showStart);
    if (wasShowingStart && doc.ledger.started) setFocusRequests(focusRequests + 1);
  }
  useEffect(() => {
    if (focusRequests > 0) goTo('protocol_metadata.review_question');
    // goTo is a new function every render; only a new request moves focus.
  }, [focusRequests]);


  // A field another view was asked for (useGoToField). Taken once: the entry is replaced, so that a
  // reload does not jump there again. Runs after the document's own ?section= effect, being the parent's.
  const location = useLocation();
  const navigate = useNavigate();
  const asked = (location.state as {goToField?: unknown} | null)?.goToField;
  useEffect(() => {
    if (typeof asked !== 'string' || !isFieldKey(asked)) return;
    navigate(location, {replace: true, state: null});
    goTo(asked);
    // Only a new request: the rest are new values every render.
  }, [asked]);

  const [searchParams] = useSearchParams();
  if (showStart) return <ProtocolStartBox doc={doc} />;
  const view = viewFromUrl(getSectionViews('protocol'), searchParams);
  return view.value === 'board' ? <ProtocolBoard doc={doc} /> : <ProtocolDocument doc={doc} />;
}
