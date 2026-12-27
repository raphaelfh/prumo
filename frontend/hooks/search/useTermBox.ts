/**
 * All the box of a concept holds: its text, what MeSH answered about it and
 * why it was refused. The concept calls it, so it outlives any drawing of the
 * box. Typing sends nothing: only `lookUp` and `pick` ask MeSH.
 */
import {useState} from 'react';

import {useFindHeadings, useMeshHeading} from '@/hooks/search/useMesh';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {isAnswerLost, searchErrorMessage} from '@/lib/search/searchErrors';
import {collapse, oneLine, termProblem, termProblemMessage, type Term} from '@/lib/search/strategyDocument';

/** What went wrong; `invalid` when the text in the box is the reason. */
interface Problem {
  text: string;
  invalid: boolean;
}

const noHeading = (): Problem => ({text: t('strategy', 'noHeading'), invalid: true});

function meshProblem(error: unknown): Problem {
  if (error instanceof ApiError && error.code === 'MESH_HEADING_UNKNOWN') return noHeading();
  const down = isAnswerLost(error) || (error instanceof ApiError && error.code === 'EXTERNAL_SERVICE_ERROR');
  return {text: down ? t('strategy', 'meshDown') : searchErrorMessage(error), invalid: false};
}

/** The server searches inside names from three characters on; a shorter one is looked up as it is. */
const SEARCHABLE = 3;

export interface TermBox {
  text: string;
  write(text: string): void;
  problem: Problem | null;
  /** MeSH is being asked. */
  pending: boolean;
  status: string | null;
  headings: string[] | null;
  synonyms: string[] | null;
  add(kind: 'word' | 'nearby'): void;
  addKeyword(keyword: string): void;
  lookUp(): void;
  pick(heading: string): void;
  closeHeadings(): void;
  dismissSynonyms(): void;
}

export function useTermBox(
  projectId: string,
  options: {
    disabled: boolean;
    boxRef: React.RefObject<HTMLInputElement | null>;
    rootRef: React.RefObject<HTMLElement | null>;
    /** Whether the concept now holds the term. */
    onAdd: (term: Term) => boolean;
    onUnfinished: OnUnfinished;
  },
): TermBox {
  const {disabled, boxRef, rootRef, onAdd, onUnfinished} = options;
  const [text, setText] = useState('');
  const [headings, setHeadings] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [synonyms, setSynonyms] = useState<string[] | null>(null);
  const find = useFindHeadings(projectId);
  const lookup = useMeshHeading(projectId);
  useUnfinished(text.trim() !== '', onUnfinished);

  // An abandoned lookup still holds the next press back.
  const pending = find.isBusy || lookup.isBusy;
  const found = headings
    ? headings.length === 1
      ? t('strategy', 'meshFoundOne')
      : fill(t('strategy', 'meshFoundMany'), {n: headings.length})
    : picked && fill(t('strategy', 'meshFound'), {heading: picked});
  const status = pending ? t('strategy', 'meshLooking') : found;

  // `reset` drops the callbacks of a lookup under way: its answer is for another text.
  const clear = () => {
    find.reset();
    lookup.reset();
    setHeadings(null);
    setProblem(null);
    setPicked(null);
  };
  const fail = (error: Error) => setProblem(meshProblem(error));
  // A button that starts a lookup is disabled while it runs and drops the focus: the box, which
  // is only read-only then, holds it.
  const holdFocus = () => boxRef.current?.focus();
  const write = (next: string) => {
    setText(oneLine(next));
    clear();
  };
  const refusal = (wanted: string, invalid: boolean): Problem | null => {
    const refused = termProblem(wanted);
    return refused && {text: termProblemMessage(refused), invalid};
  };

  const add = (kind: 'word' | 'nearby') => {
    if (disabled || pending) return;
    const refused = refusal(text, true);
    if (refused) {
      setProblem(refused);
      return;
    }
    // Not taken: the text stays where the person can read it.
    if (!onAdd({kind, text: collapse(text)})) return;
    write('');
    holdFocus();
  };

  const addKeyword = (keyword: string) => {
    if (disabled || pending) return;
    const refused = refusal(keyword, false);
    setProblem(refused);
    if (!refused) onAdd({kind: 'word', text: collapse(keyword)});
  };

  const lookUp = () => {
    const wanted = collapse(text);
    if (disabled || pending || !wanted) return;
    clear();
    const refused = refusal(wanted, true);
    if (refused) {
      setProblem(refused);
      return;
    }
    holdFocus();
    if ([...wanted].length < SEARCHABLE) {
      lookup.mutate(wanted, {onSuccess: (answer) => setHeadings([answer.heading]), onError: fail});
      return;
    }
    find.mutate(wanted, {
      onSuccess: (answer) => {
        if (answer.headings.length === 0) setProblem(noHeading());
        else setHeadings(answer.headings.map((hit) => hit.heading));
      },
      onError: fail,
    });
  };

  const pick = (heading: string) => {
    if (disabled || pending) return;
    setProblem(null);
    holdFocus();
    lookup.mutate(heading, {
      onSuccess: (answer) => {
        const term: Term = {kind: 'mesh', heading: answer.heading, descriptor: answer.descriptor, narrower: true};
        if (!onAdd(term)) return;
        // Not from somebody who went elsewhere while MeSH answered.
        const stayed = document.activeElement === document.body || rootRef.current?.contains(document.activeElement);
        write('');
        setPicked(answer.heading);
        setSynonyms(answer.synonyms);
        if (stayed) holdFocus();
      },
      onError: fail,
    });
  };

  return {
    text,
    write,
    problem,
    pending,
    status,
    headings,
    synonyms,
    add,
    addKeyword,
    lookUp,
    pick,
    closeHeadings: () => {
      clear();
      holdFocus();
    },
    dismissSynonyms: () => {
      setSynonyms(null);
      holdFocus();
    },
  };
}
