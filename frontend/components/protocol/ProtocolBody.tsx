import {useEffect, useState} from 'react';
import {useLocation, useNavigate, useSearchParams} from 'react-router';

import {ProtocolBoard} from '@/components/protocol/ProtocolBoard';
import {ProtocolDocument} from '@/components/protocol/ProtocolDocument';
import {ProtocolStartBox} from '@/components/protocol/ProtocolStartBox';
import {START_HEADING_ID} from '@/hooks/protocol/headerFocus';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {isStarting, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {isFieldKey} from '@/lib/protocol/fields';
import {editsOutsideSearches, isUnstarted} from '@/lib/protocol/ledger';
import {sectionOfParam} from '@/lib/protocol/sectionParam';
import {isBoard} from '@/lib/protocol/view';

/**
 * The start box while a manager has nothing written outside the section Searches, otherwise the view the
 * URL names: the document or the board. A reader who cannot edit gets the empty view: a box to type in
 * would promise what they cannot do.
 */
export function ProtocolBody({doc}: {doc: ProtocolDocumentApi}) {
  const showStart = useProtocolFact(doc, isStarting) && doc.ledger.read.can_edit;
  const goTo = useGoToField();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const state = location.state as {goToField?: unknown; goToSection?: unknown} | null;
  // A later section asked for in the sidebar: it is filled in by hand, and the document scrolls to it.
  const section = sectionOfParam(searchParams.get('section'));
  const toSection = state?.goToSection === true && section !== null && section !== 'question';
  const opensSection = showStart && toSection;
  useEffect(() => {
    if (opensSection) doc.start('');
    // Only a new request: `doc` is new every render.
  }, [opensSection]);

  // The research question asked for there while nothing is written or typed outside the section Searches:
  // always the start box, whatever was open before. Taken once, so that "Fill it in myself" is not sent back to it.
  const untouched = !useProtocolFact(doc, editsOutsideSearches) && isUnstarted(doc.ledger.read) && doc.ledger.read.can_edit;
  const asksStart = state?.goToSection === true && section === 'question' && untouched ? location.key : null;
  useEffect(() => {
    if (asksStart === null) return;
    doc.backToStart();
    navigate(location, {replace: true, state: null});
    // Only a new request: the rest are new values every render.
  }, [asksStart]);

  // "Fill it in myself" opens the document: the review question is where the person goes next.
  const [wasShowingStart, setWasShowingStart] = useState(showStart);
  const [focusRequests, setFocusRequests] = useState(0);
  const [startReturns, setStartReturns] = useState(0);
  if (showStart !== wasShowingStart) {
    setWasShowingStart(showStart);
    if (wasShowingStart && doc.ledger.started && !toSection) setFocusRequests(focusRequests + 1);
    if (showStart) setStartReturns(startReturns + 1);
  }
  // The box took the document's place: a focus that was in the document fell to the body.
  useEffect(() => {
    if (startReturns > 0 && document.activeElement === document.body) document.getElementById(START_HEADING_ID)?.focus();
  }, [startReturns]);
  useEffect(() => {
    if (focusRequests > 0) goTo('protocol_metadata.review_question');
    // goTo is a new function every render; only a new request moves focus.
  }, [focusRequests]);

  // A field another view was asked for (useGoToField). Taken once: the entry is replaced, so that a
  // reload does not jump there again. Runs after the document's own ?section= effect, being the parent's.
  const asked = state?.goToField;
  useEffect(() => {
    if (typeof asked !== 'string' || !isFieldKey(asked)) return;
    navigate(location, {replace: true, state: null});
    goTo(asked);
    // Only a new request: the rest are new values every render.
  }, [asked]);

  if (showStart) return <ProtocolStartBox doc={doc} />;
  return isBoard(searchParams) ? <ProtocolBoard doc={doc} /> : <ProtocolDocument doc={doc} />;
}
