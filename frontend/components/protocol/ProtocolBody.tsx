import {useEffect, useState} from 'react';

import {ProtocolDocument} from '@/components/protocol/ProtocolDocument';
import {ProtocolStartBox} from '@/components/protocol/ProtocolStartBox';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {isStarting, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';

/**
 * The start box while a manager has nothing written, the document otherwise. A reader who cannot edit
 * gets the empty document: a box to type in would promise what they cannot do.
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

  return showStart ? <ProtocolStartBox doc={doc} /> : <ProtocolDocument doc={doc} />;
}
