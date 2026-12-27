/**
 * One concept: its header and, while it is open, its name, its terms and the
 * ways to add one. Closed, all of it stays mounted: a name that cannot be saved
 * and a term half typed stay in their boxes, and the header says so. The
 * document keeps the last good ones.
 */
import {Trash2} from 'lucide-react';
import {useEffect, useId, useRef, useState} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {AddTermBox} from '@/components/search/strategy/AddTermBox';
import {ConceptHeader} from '@/components/search/strategy/ConceptHeader';
import {SuggestTerms, type Closed} from '@/components/search/strategy/SuggestTerms';
import {TermRow} from '@/components/search/strategy/TermRow';
import {Input} from '@/components/ui/input';
import type {ConceptFigures} from '@/hooks/search/useConceptCounts';
import type {Suggestions} from '@/hooks/search/useSuggestions';
import {useTermBox} from '@/hooks/search/useTermBox';
import type {TermCounts} from '@/hooks/search/useTermCounts';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {recordsText} from '@/lib/search/recordsText';
import {
  addTerm,
  MAX_TERMS,
  nameProblem,
  oneLine,
  removeTerm,
  renameConcept,
  replaceTerm,
  sameTerm,
  type BlocksStrategy,
  type Term,
} from '@/lib/search/strategyDocument';
import {suggestionState, type SuggestionState} from '@/lib/search/suggestionState';
import {cn} from '@/lib/utils';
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
  /** Its place in the query, from 1. */
  number: number;
  open: boolean;
  onToggle: () => void;
  /** The protocol's own words for its element: shown, never made a term. */
  protocolText: string;
  /** The keywords of the protocol, each once. */
  keywords: string[];
  saved: StrategyRead | null;
  countOf: TermCounts['countOf'];
  /** What PubMed has for it. */
  figure: ReturnType<ConceptFigures['figureOf']>;
  /** What the query finds without it says something, and can be known. */
  comparable: boolean;
  suggestions: Suggestions;
  /** Why no term can be suggested over the strategy as it is, or `null`. */
  closed: Closed;
  canReview: boolean;
  locked: boolean;
  /** The view is on screen. */
  visible: boolean;
  /** Just added: the name box takes the focus. */
  autoFocus: boolean;
  onChange: ChangeBlocks;
  onRemove: () => void;
  onUnfinished: OnUnfinished;
}

/** What the query finds without the concept; nothing while that is on its way. */
function WithoutConcept({figure}: {figure: ConceptBlockProps['figure']}) {
  if (!figure || figure === 'counting') return null;
  const {without, withoutEarlier: earlier} = figure;
  // The earlier query may have had too few concepts for it: nothing was missed.
  if (without === null && earlier) return null;
  return (
    <p className={cn('text-xs text-muted-foreground tabular-nums', earlier && 'opacity-60')}>
      {without === null
        ? t('strategy', 'withoutNotCounted')
        : fill(t('strategy', 'without'), {records: recordsText(without, earlier)})}
    </p>
  );
}

function suggestionNote(state: SuggestionState): string | null {
  if (state === null) return null;
  if (typeof state === 'number') {
    return state === 1 ? t('strategy', 'closedOne') : fill(t('strategy', 'closedMany'), {n: state});
  }
  if (state === 'working') return t('strategy', 'closedSuggesting');
  return t('strategy', state === 'nothing' ? 'closedNothing' : 'closedProblem');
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
  const {projectId, concept, open, protocolText, saved, countOf, canReview, locked, autoFocus, onChange, onRemove} =
    props;
  const panelId = useId();
  const errorId = useId();
  const fullId = useId();
  const nameRef = useRef<HTMLInputElement>(null);
  const boxRef = useRef<HTMLInputElement>(null);
  const boxRoot = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [name, setName] = useState(concept.name);
  /** The name the box already accounts for, and the version it came from. */
  const [seen, setSeen] = useState({name: concept.name, saved});
  const [typing, setTyping] = useState(false);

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

  /** Onto the menu of the row at `index`, or the box when there is none. Before the edit: rows keep their nodes. */
  const focusRow = (index: number) => {
    const buttons = list.current?.querySelectorAll<HTMLElement>('[data-term-menu]');
    (buttons?.[index] ?? boxRef.current)?.focus();
  };
  const remove = (index: number) => {
    focusRow(index + 1 < concept.terms.length ? index + 1 : index - 1);
    onChange((document) => removeTerm(document, concept.id, index));
  };
  const replace = (index: number, next: Term) => {
    // Merged into a row already there: this one goes, so the focus moves to that one.
    const same = concept.terms.findIndex((term, i) => i !== index && sameTerm(term, next));
    if (same >= 0) {
      // The node that stays is that of the key the row will have, not always that of the row.
      const kept = concept.terms.filter((_, i) => i !== index);
      const key = rowKeys(kept)[same > index ? same - 1 : same];
      focusRow(rowKeys(concept.terms).indexOf(key));
    }
    onChange((document) => replaceTerm(document, concept.id, index, next));
  };
  const add = (term: Term) => onChange((document) => addTerm(document, concept.id, term));

  const full = concept.terms.length >= MAX_TERMS;
  const box = useTermBox(projectId, {
    disabled: locked || full,
    boxRef,
    rootRef: boxRoot,
    // A term the concept has is taken too: there is nothing left to add.
    onAdd: (term) => {
      let there = false;
      // Seen in the document as it is by then: a row may have gone while MeSH was asked.
      const added = onChange((document) => {
        const now = document.concepts.find(({id}) => id === concept.id);
        there = now?.terms.some((other) => sameTerm(other, term)) ?? false;
        return addTerm(document, concept.id, term);
      });
      return there || added;
    },
    onUnfinished: props.onUnfinished,
    taken: (term) => concept.terms.some((other) => sameTerm(other, term)),
  });
  const keys = rowKeys(concept.terms);
  const reasonId = full ? fullId : undefined;
  const notes =
    open || !canReview
      ? []
      : [
          problem && t('strategy', 'closedName'),
          box.text.trim() && t('strategy', 'closedTerm'),
          box.pending && t('strategy', 'closedLooking'),
          // Of those on screen while MeSH is asked, one is chosen already.
          box.headings && !box.pending && t('strategy', 'closedHeadings'),
          // With a text in the box, that is what is said of it.
          !box.text.trim() && box.problem && t('strategy', 'closedBox'),
          box.synonyms?.length && t('strategy', 'closedNames'),
          suggestionNote(suggestionState(props.suggestions, concept)),
        ].filter((note): note is string => Boolean(note));

  return (
    <div role="group" aria-label={concept.name} className="py-1">
      <ConceptHeader
        number={props.number}
        name={concept.name}
        terms={concept.terms.length}
        figure={canReview ? props.figure : undefined}
        open={open}
        panelId={panelId}
        notes={notes}
        onToggle={props.onToggle}
      />
      <div id={panelId} hidden={!open} className="grid gap-2 py-2">
        {canReview && (
          <div className="flex items-center gap-1">
            <Input
              ref={nameRef}
              size="sm"
              className="font-medium [@media(pointer:coarse)]:min-h-11"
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
                visible={props.visible && open}
                meshPending={box.pending}
                count={countOf(term)}
                onChange={(next) => replace(index, next)}
                onSynonyms={box.synonymsOf}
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
            <AddTermBox
              box={box}
              concept={concept}
              keywords={props.keywords}
              disabled={locked || full}
              reasonId={reasonId}
              boxRef={boxRef}
              rootRef={boxRoot}
            />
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
            {props.comparable && <WithoutConcept figure={props.figure} />}
          </>
        )}
      </div>
    </div>
  );
}
