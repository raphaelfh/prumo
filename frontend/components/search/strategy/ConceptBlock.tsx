/**
 * One concept: its name, its terms and the ways to add one. A name that cannot
 * be saved and a term half typed stay in their boxes; the document keeps the
 * last good ones.
 */
import {Trash2} from 'lucide-react';
import {useEffect, useId, useRef, useState} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {AddTerm} from '@/components/search/strategy/AddTerm';
import {MeshPicker} from '@/components/search/strategy/MeshPicker';
import {SuggestTerms, type Closed} from '@/components/search/strategy/SuggestTerms';
import {SynonymList} from '@/components/search/strategy/SynonymList';
import {TermRow} from '@/components/search/strategy/TermRow';
import {Input} from '@/components/ui/input';
import type {Suggestions} from '@/hooks/search/useSuggestions';
import type {TermCounts} from '@/hooks/search/useTermCounts';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {
  addTerm,
  MAX_TERMS,
  nameProblem,
  oneLine,
  removeTerm,
  renameConcept,
  replaceTerm,
  sameTerm,
  termProblem,
  type BlocksStrategy,
  type Term,
} from '@/lib/search/strategyDocument';
import type {StrategyRead} from '@/services/strategyService';

type Concept = BlocksStrategy['concepts'][number];

/**
 * An edit over the document as it is when it is applied; `from` as in `StrategyDraft.edit`.
 * Answers whether the draft took it: not when it changed nothing, nor while a conflict waits.
 */
export type ChangeBlocks = (apply: (document: BlocksStrategy) => BlocksStrategy, from?: StrategyRead | null) => boolean;

interface ConceptBlockProps {
  projectId: string;
  concept: Concept;
  /** The protocol's own words for its element: shown, never made a term. */
  protocolText: string;
  saved: StrategyRead | null;
  countOf: TermCounts['countOf'];
  suggestions: Suggestions;
  /** Why no term can be suggested over the strategy as it is, or `null`. */
  closed: Closed;
  canReview: boolean;
  locked: boolean;
  /** Just added: the name box takes the focus. */
  autoFocus: boolean;
  onChange: ChangeBlocks;
  onRemove: () => void;
  onUnfinished: OnUnfinished;
}

/** Stable while a term changes how it is matched, so its row keeps the focus. */
function rowKeys(terms: Term[]): string[] {
  const seen = new Map<string, number>();
  return terms.map((term) => {
    const id = term.kind === 'mesh' ? term.descriptor : term.text;
    const n = seen.get(id) ?? 0;
    seen.set(id, n + 1);
    return `${id}#${n}`;
  });
}

export function ConceptBlock(props: ConceptBlockProps) {
  const {projectId, concept, protocolText, saved, countOf, canReview, locked, autoFocus, onChange, onRemove} =
    props;
  const errorId = useId();
  const fullId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const wordRef = useRef<HTMLInputElement>(null);
  const meshRef = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [name, setName] = useState(concept.name);
  /** The name the box already accounts for, and the version it came from. */
  const [seen, setSeen] = useState({name: concept.name, saved});
  const [typing, setTyping] = useState(false);
  const [offered, setOffered] = useState<string[] | null>(null);

  const problem = nameProblem(name);
  // An empty one needs no question: the last name comes back as the box is left.
  useUnfinished(canReview && problem === 'long', props.onUnfinished);
  // A saved name comes back trimmed: the spaces alone are no news.
  const stale = seen.name.trim() !== concept.name.trim();
  if (stale && (locked || (!typing && !problem))) {
    setName(concept.name);
    setSeen({name: concept.name, saved});
  }

  useEffect(() => {
    if (autoFocus) nameRef.current?.focus();
  }, [autoFocus]);

  const rename = (next: string) => {
    setName(next);
    if (nameProblem(next)) return;
    onChange((document) => renameConcept(document, concept.id, next), stale ? seen.saved : undefined);
    setSeen({name: next, saved: stale ? seen.saved : saved});
  };

  /** Onto the removal of the row at `index`, or the word box when there is none. Before the edit: rows keep their nodes. */
  const focusRow = (index: number) => {
    const buttons = list.current?.querySelectorAll<HTMLElement>('[data-remove-term]');
    (buttons?.[index] ?? wordRef.current)?.focus();
  };
  const remove = (index: number) => {
    focusRow(index + 1 < concept.terms.length ? index + 1 : index - 1);
    onChange((document) => removeTerm(document, concept.id, index));
  };
  const replace = (index: number, next: Term) => {
    // Merged into a row already there: this one goes, so the focus moves to that one.
    const same = concept.terms.findIndex((term, i) => i !== index && sameTerm(term, next));
    if (same >= 0) focusRow(same);
    onChange((document) => replaceTerm(document, concept.id, index, next));
  };
  const add = (term: Term) => onChange((document) => addTerm(document, concept.id, term));

  const synonyms = offered?.filter(
    (synonym) =>
      !termProblem(synonym, 'word') && !concept.terms.some((term) => sameTerm(term, {kind: 'word', text: synonym})),
  );
  const full = concept.terms.length >= MAX_TERMS;
  const keys = rowKeys(concept.terms);
  const reasonId = full ? fullId : undefined;

  return (
    <div role="group" aria-label={concept.name} className="grid gap-2 py-2">
      {canReview ? (
        <div className="flex items-center gap-1">
          <Input
            ref={nameRef}
            data-concept-name
            size="sm"
            className="font-medium"
            aria-label={t('strategy', 'conceptName')}
            aria-invalid={problem !== null}
            aria-describedby={problem ? errorId : undefined}
            readOnly={locked}
            value={name}
            onChange={(event) => rename(oneLine(event.target.value))}
            onFocus={() => setTyping(true)}
            onBlur={() => {
              setTyping(false);
              if (nameProblem(name) === 'empty') setName(concept.name);
            }}
          />
          <IconButton label={t('strategy', 'removeConcept')} icon={<Trash2 />} disabled={locked} onClick={onRemove} />
        </div>
      ) : (
        <h3 className="font-medium text-foreground">{concept.name}</h3>
      )}
      {canReview && problem && (
        <p id={errorId} role="alert" className="text-destructive">
          {t('strategy', problem === 'empty' ? 'nameEmpty' : 'nameLong')}
        </p>
      )}
      {protocolText && (
        <p className="text-xs text-muted-foreground">
          {t('strategy', 'fromProtocol')}: {protocolText}
        </p>
      )}
      {concept.terms.length > 0 && (
        <ul ref={list} className="grid gap-1">
          {concept.terms.map((term, index) => (
            <TermRow
              key={keys[index]}
              term={term}
              canReview={canReview}
              locked={locked}
              count={countOf(term)}
              onChange={(next) => replace(index, next)}
              onRemove={() => remove(index)}
            />
          ))}
        </ul>
      )}
      {canReview && (
        <>
          {full && (
            <p id={fullId} className="text-xs text-muted-foreground">
              {fill(t('strategy', 'termsFull'), {n: MAX_TERMS})}
            </p>
          )}
          <AddTerm
            inputRef={wordRef}
            disabled={locked || full}
            reasonId={reasonId}
            onAdd={add}
            onUnfinished={props.onUnfinished}
          />
          <MeshPicker
            projectId={projectId}
            inputRef={meshRef}
            disabled={locked || full}
            reasonId={reasonId}
            onPick={(found) => {
              add({kind: 'mesh', heading: found.heading, descriptor: found.descriptor, narrower: true});
              setOffered(found.synonyms);
            }}
            onUnfinished={props.onUnfinished}
          />
          {synonyms && synonyms.length > 0 && (
            <SynonymList
              synonyms={synonyms}
              disabled={locked || full}
              onAdd={(synonym) => {
                // The last one closes the list.
                if (synonyms.length === 1) meshRef.current?.focus();
                add({kind: 'word', text: synonym});
              }}
              onDismiss={() => {
                setOffered(null);
                meshRef.current?.focus();
              }}
            />
          )}
          <SuggestTerms
            projectId={projectId}
            concept={concept}
            suggestions={props.suggestions}
            version={saved?.row_version ?? null}
            closed={props.closed}
            full={full}
            reasonId={reasonId}
            onAdd={add}
          />
        </>
      )}
    </div>
  );
}
