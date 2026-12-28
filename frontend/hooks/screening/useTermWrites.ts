/**
 * What the person does with key terms: add, remove, hide, and each of them back. The page has it
 * before the server answers; a refusal takes it back and says so, with Retry. Each write goes to
 * the address it was made at, also when another record is open by then.
 */
import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import type {ErrorResult} from '@/lib/error-utils';
import {screeningKeys} from '@/lib/query-keys/screening';
import {announce} from '@/lib/screening/announce';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {sameTerm} from '@/lib/screening/termGroups';
import type {TermTarget} from '@/lib/screening/termTargets';
import {
  addKeyTerm,
  changeKeyTerm,
  type HiddenKeyTerm,
  type KeyTermChange,
  type KeyTermRead,
  type KeyTermsRead,
  type TermsAddress,
} from '@/services/keyTermsService';

/** What the screen says of the last write, in one line. */
export interface TermNote {
  text: string;
  /** Undo or Retry, and the word it is about. */
  action?: {kind: 'undo' | 'retry'; word: string; run: () => void};
}

/** Where the person is: a record as they may see it now, or no record. */
export interface TermsPlace {
  /** Null on the home and the lists. */
  assignmentId: string | null;
  /** Another one for another record, and for another answer on this one. */
  key: string;
  /** The person has answered the record, or there is none: only then may a suggestion show. */
  isAnswered: boolean;
}

type Patch = (read: KeyTermsRead) => KeyTermsRead;

/** At its old place, or last. A word the person has already stays as it is. */
const withTerm =
  (term: KeyTermRead, at = Infinity): Patch =>
  (read) => {
    if (read.terms.some((there) => there.mine && sameTerm(there) === sameTerm(term))) return read;
    const others = read.terms.filter((there) => sameTerm(there) !== sameTerm(term));
    return {
      ...read,
      terms: [...others.slice(0, at), term, ...others.slice(at)],
      hidden: term.mine ? read.hidden : read.hidden.filter((there) => sameTerm(there) !== sameTerm(term)),
    };
  };

const withoutTerm =
  (term: KeyTermRead): Patch =>
  (read) => {
    if (term.mine) return {...read, terms: read.terms.filter(({id}) => id !== term.id)};
    const {text, criterion_id, criterion_text, element} = term;
    const isSame = (there: Pick<KeyTermRead, 'text' | 'criterion_id' | 'element'>) => sameTerm(there) === sameTerm(term);
    return {
      ...read,
      terms: read.terms.filter((there) => there.mine || !isSame(there)),
      hidden: [...read.hidden.filter((there) => !isSame(there)), {text, criterion_id, criterion_text, element}],
    };
  };

export function addedText({number, element, label}: Pick<TermTarget, 'number' | 'element' | 'label'>): string {
  if (number !== null) return t('keyTerms', 'addedToCriterion').replace('{{n}}', String(number));
  return element ? t('keyTerms', 'addedToElement').replace('{{element}}', () => label) : t('keyTerms', 'added');
}

/** The person already has as many as fit: the page lets nothing else through that this code names. */
const whyNot = (error: Error) =>
  error instanceof ApiError && error.code === 'VALIDATION_ERROR'
    ? t('keyTerms', 'tooManyTerms')
    : screeningErrorMessage(error);

const about = (key: 'notAdded' | 'notRemoved' | 'notBack' | 'removed' | 'hidden', word: string) =>
  t('keyTerms', key).replace('{{term}}', () => word);

const bodyOf = (term: KeyTermRead, isBack: boolean): KeyTermChange =>
  term.mine
    ? {kind: isBack ? 'restored' : 'removed', term_id: term.id!}
    : {
        kind: isBack ? 'shown' : 'hidden',
        text: term.text,
        criterion_id: term.criterion_id ?? undefined,
        element: term.element ?? undefined,
      };

interface Write {
  patch: Patch;
  /**
   * A colleague's word, or one that may be: drawn only at the place it was seen, and the reads of
   * other records do not get it.
   */
  hereOnly?: boolean;
  /** What the reads that are kept get when it is stored. Left out, they are read again first. */
  stored?: Patch;
}

interface Change {
  at: TermsAddress;
  term: KeyTermRead;
  isBack: boolean;
  /** Where it stood in the list. */
  index?: number;
  /** Nothing says yet whose word it is. */
  isUnknown?: boolean;
}

/** The criterion of a suggestion; no `number` where the page has it no more. */
type UsedWord = Pick<TermTarget, 'number' | 'label'> & {criterionId: string};
type SendUse = () => Promise<ErrorResult<unknown>>;

export function useTermWrites(projectId: string, place: TermsPlace | null) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<readonly (Write & {id: number; placeKey: string})[]>([]);
  const [note, setNote] = useState<TermNote | null>(null);
  const placeKey = place?.key ?? null;
  const assignmentId = place?.assignmentId;
  /** The record that is open when an answer arrives. */
  const openRef = useRef(assignmentId);
  const lastId = useRef(0);
  const isMounted = useRef(false);
  /** One change at a time: an Undo must not arrive before what it takes back. */
  const lastChange = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    openRef.current = assignmentId;
  }, [assignmentId]);
  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
    };
  }, []);

  const queryKey = screeningKeys.terms(projectId);
  const store = async (patch: Patch | undefined) => {
    // A read on its way is from before the write.
    await queryClient.cancelQueries({queryKey});
    if (patch) queryClient.setQueriesData<KeyTermsRead>({queryKey}, (read) => read && patch(read));
    const again = queryClient.invalidateQueries({queryKey});
    if (!patch) await again;
  };
  /** Draws it, sends it, and lets go of it once the reads have it or it is refused. */
  const write = async <T,>(drawn: Write, send: () => Promise<ErrorResult<T>>, storedAs?: (data: T) => Patch) => {
    setNote(null);
    lastId.current += 1;
    const id = lastId.current;
    setPending((all) => [...all, {...drawn, id, placeKey: placeKey ?? ''}]);
    const result = await send();
    if (result.ok) await store(storedAs ? storedAs(result.data) : drawn.stored);
    setPending((all) => all.filter((one) => one.id !== id));
    return result;
  };
  const say = (next: TermNote) => {
    if (!isMounted.current) return void toast.error(next.text);
    setNote(next);
    announce(next.text);
  };

  const refuse = (error: Error, key: 'notAdded' | 'notRemoved' | 'notBack', word: string, retry: () => void) => {
    if (error instanceof ApiError && error.code === 'CRITERION_CHANGED') {
      const stale = [screeningKeys.config(projectId), screeningKeys.records(projectId), queryKey];
      stale.forEach((one) => void queryClient.invalidateQueries({queryKey: one}));
      return say({text: t('keyTerms', 'criteriaChanged')});
    }
    // It is not there any more: trying again changes nothing.
    const isGone = error instanceof ApiError && error.status === 404;
    if (isGone) void queryClient.invalidateQueries({queryKey});
    say({
      text: `${about(key, word)} ${whyNot(error)}`,
      action: isGone ? undefined : {kind: 'retry', word, run: retry},
    });
  };

  const change = async (what: Change): Promise<void> => {
    const {at, term, isBack, index, isUnknown = false} = what;
    const known = isBack ? withTerm(term, index) : withoutTerm(term);
    const patch: Patch = isUnknown ? (read) => read : known;
    const hereOnly = isBack && !term.mine && (isUnknown || term.origin !== 'protocol');
    const result = await write({patch, hereOnly, stored: hereOnly ? undefined : patch}, () => {
      const sent = lastChange.current.then(() => changeKeyTerm(at, bodyOf(term, isBack)));
      lastChange.current = sent;
      return sent;
    });
    if (!result.ok) refuse(result.error, isBack ? 'notBack' : 'notRemoved', term.text, () => void change(what));
  };

  const add = async (at: TermsAddress, text: string, target: TermTarget): Promise<void> => {
    const {criterionId, element, label} = target;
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
    const result = await write(
      {patch: withTerm(shown)},
      () => addKeyTerm(at, {text, criterion_id: criterionId ?? undefined, element: element ?? undefined}),
      (stored) => withTerm(stored),
    );
    if (!result.ok) return refuse(result.error, 'notAdded', text, () => void add(at, text, target));
    // Beside another record it would be about words that are not on the screen.
    if (!isMounted.current || openRef.current !== at.assignmentId) return;
    const stored = result.data;
    say({
      text: addedText(target),
      action: stored.id ? {kind: 'undo', word: text, run: () => void change({at, term: stored, isBack: false})} : undefined,
    });
  };

  const putInUse = async (text: string, {criterionId, label, number}: UsedWord, send: SendUse, retry: () => void) => {
    const shown: KeyTermRead = {
      id: null,
      text,
      origin: 'ai',
      criterion_id: criterionId,
      criterion_text: label,
      element: null,
      mine: true,
      added_by: null,
    };
    const result = await write({patch: withTerm(shown)}, send);
    if (!result.ok) refuse(result.error, 'notAdded', text, retry);
    else if (isMounted.current && openRef.current === assignmentId) say({text: addedText({number, element: null, label})});
    return result.ok;
  };

  const address = assignmentId === undefined ? null : {projectId, assignmentId};
  return {
    /** The terms as the person left them, whether or not the server has answered. */
    withMine: (read: KeyTermsRead): KeyTermsRead =>
      pending
        .filter((one) => !one.hereOnly || one.placeKey === placeKey)
        .reduce((so_far, {patch}) => patch(so_far), read),
    note,
    dropNote: () => setNote(null),
    add: (text: string, target: TermTarget) => {
      if (address) void add(address, text, target);
    },
    /** A suggestion the person takes, sent by who holds it. Whether it was stored. */
    putInUse,
    /** Their own is removed, for colleagues too in time; another's is hidden for them alone. */
    takeAway: (term: KeyTermRead) => {
      if (!address || (term.mine && !term.id)) return;
      announce(about(term.mine ? 'removed' : 'hidden', term.text));
      void change({at: address, term, isBack: false});
    },
    putBack: (term: KeyTermRead, index: number) => {
      if (address) void change({at: address, term, isBack: true, index});
    },
    /** Whose it is comes with the read, so its row stays where it is until then. */
    showAgain: (hidden: HiddenKeyTerm) => {
      if (!address) return;
      const term: KeyTermRead = {...hidden, id: null, origin: 'person', mine: false, added_by: null};
      void change({at: address, term, isBack: true, isUnknown: true});
    },
  };
}

