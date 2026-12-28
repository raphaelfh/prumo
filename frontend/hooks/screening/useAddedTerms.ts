/**
 * The person's own words, added beside a record and taken back. A word is marked before the server
 * answers; a refusal takes the mark away and says so, with Retry. Each write goes to the address of
 * the record it was made beside, also when another one is open by then.
 */
import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {screeningKeys} from '@/lib/query-keys/screening';
import {announce} from '@/lib/screening/announce';
import {screeningErrorMessage} from '@/lib/screening/errors';
import type {TermTarget} from '@/lib/screening/termTargets';
import {addKeyTerm, removeKeyTerm, type KeyTermRead, type KeyTermsRead} from '@/services/keyTermsService';

/** What the line above the bar says of the last write. */
export interface TermNote {
  text: string;
  /** Undo or Retry, and the word it is about. */
  action?: {kind: 'undo' | 'retry'; word: string; run: () => void};
}

interface Adding {
  assignmentId: string;
  text: string;
  target: TermTarget;
}

function addedText({number, element, label}: TermTarget): string {
  if (number !== null) return t('keyTerms', 'addedToCriterion').replace('{{n}}', String(number));
  return element ? t('keyTerms', 'addedToElement').replace('{{element}}', () => label) : t('keyTerms', 'added');
}

/** The person already has as many as fit: the menu lets nothing else through that this code names. */
const whyNot = (error: Error) =>
  error instanceof ApiError && error.code === 'VALIDATION_ERROR'
    ? t('keyTerms', 'tooManyTerms')
    : screeningErrorMessage(error);

const refusedText = (key: 'notAdded' | 'notRemoved', word: string, error: Error) =>
  `${t('keyTerms', key).replace('{{term}}', () => word)} ${whyNot(error)}`;

export function useAddedTerms(projectId: string, assignmentId: string | undefined) {
  const queryClient = useQueryClient();
  const [adding, setAdding] = useState<readonly {id: number; term: KeyTermRead}[]>([]);
  const [removing, setRemoving] = useState<readonly string[]>([]);
  const [note, setNote] = useState<TermNote | null>(null);
  /** The record that is open when an answer arrives. */
  const openRef = useRef(assignmentId);
  const lastId = useRef(0);
  const isMounted = useRef(false);
  useEffect(() => {
    openRef.current = assignmentId;
  }, [assignmentId]);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  /** Every read of the terms that is kept has the change at once, then all are read again. */
  const store = async (change: (terms: KeyTermRead[]) => KeyTermRead[]) => {
    const queryKey = screeningKeys.terms(projectId);
    // A read on its way is from before the write.
    await queryClient.cancelQueries({queryKey});
    queryClient.setQueriesData<KeyTermsRead>({queryKey}, (read) => read && {...read, terms: change(read.terms)});
    void queryClient.invalidateQueries({queryKey});
  };
  const say = (next: TermNote) => {
    if (!isMounted.current) return void toast.error(next.text);
    setNote(next);
    announce(next.text);
  };

  const remove = async (beside: string, term: KeyTermRead & {id: string}) => {
    setNote(null);
    setRemoving((ids) => [...ids, term.id]);
    const result = await removeKeyTerm(beside, term.id);
    if (result.ok) await store((terms) => terms.filter(({id}) => id !== term.id));
    setRemoving((ids) => ids.filter((id) => id !== term.id));
    if (result.ok) return;
    say({
      text: refusedText('notRemoved', term.text, result.error),
      action: {kind: 'retry', word: term.text, run: () => void remove(beside, term)},
    });
  };

  const add = async (what: Adding) => {
    const {assignmentId: beside, text, target} = what;
    const {criterionId, element, label} = target;
    setNote(null);
    lastId.current += 1;
    const id = lastId.current;
    const shown: KeyTermRead = {
      id: null,
      text,
      origin: 'person',
      criterion_id: criterionId,
      criterion_text: criterionId === null && element === null ? null : label,
      element,
      mine: true,
      added_by: null,
    };
    setAdding((terms) => [...terms, {id, term: shown}]);
    const result = await addKeyTerm(beside, {
      text,
      criterion_id: criterionId ?? undefined,
      element: element ?? undefined,
    });
    if (result.ok) {
      const stored = result.data;
      await store((terms) => [...terms.filter((term) => term.id !== stored.id), stored]);
      setAdding((terms) => terms.filter((term) => term.id !== id));
      // Beside another record it would be about words that are not on the screen.
      if (!isMounted.current || openRef.current !== beside) return;
      const termId = stored.id;
      say({
        text: addedText(target),
        action: termId ? {kind: 'undo', word: text, run: () => void remove(beside, {...stored, id: termId})} : undefined,
      });
      return;
    }
    setAdding((terms) => terms.filter((term) => term.id !== id));
    if (result.error instanceof ApiError && result.error.code === 'CRITERION_CHANGED') {
      const stale = [screeningKeys.config(projectId), screeningKeys.records(projectId), screeningKeys.terms(projectId)];
      stale.forEach((queryKey) => void queryClient.invalidateQueries({queryKey}));
      say({text: t('keyTerms', 'criteriaChanged')});
      return;
    }
    say({
      text: refusedText('notAdded', text, result.error),
      action: {kind: 'retry', word: text, run: () => void add(what)},
    });
  };

  return {
    /** The terms as the person left them, whether or not the server has answered. */
    withMine: (terms: readonly KeyTermRead[]): KeyTermRead[] => [
      ...terms.filter(({id}) => id === null || !removing.includes(id)),
      ...adding.map(({term}) => term),
    ],
    note,
    dropNote: () => setNote(null),
    add: (text: string, target: TermTarget) => {
      if (assignmentId) void add({assignmentId, text, target});
    },
  };
}
