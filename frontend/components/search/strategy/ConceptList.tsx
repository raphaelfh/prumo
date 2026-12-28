/**
 * The concepts of a strategy, joined by AND, one open at a time, and those of
 * the protocol not used, each of which goes in by a press.
 */
import {useEffect, useId, useLayoutEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {Choice} from '@/components/search/strategy/Choice';
import {ConceptBlock, type ChangeBlocks} from '@/components/search/strategy/ConceptBlock';
import type {Closed} from '@/components/search/strategy/SuggestTerms';
import {Button} from '@/components/ui/button';
import type {ConceptFigures} from '@/hooks/search/useConceptCounts';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import type {Suggestions} from '@/hooks/search/useSuggestions';
import type {TermCounts} from '@/hooks/search/useTermCounts';
import type {OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {scrollIntoPane} from '@/lib/runs/paneScroll';
import type {ConceptSign} from '@/lib/search/conceptSigns';
import {
  addConcept,
  canCompare,
  MAX_CONCEPTS,
  removeConcept,
  restoreConcept,
  sameTerm,
  type BlocksStrategy,
} from '@/lib/search/strategyDocument';
import type {StrategyPageRead} from '@/services/strategyService';

/** Longer than a plain message: it holds the way back. */
const UNDO_MS = 10_000;

interface ConceptListProps {
  projectId: string;
  document: BlocksStrategy;
  /** Of `document`: one for each concept, in its order. */
  signs: ConceptSign[];
  page: StrategyPageRead;
  saved: StrategyDraft['saved'];
  countOf: TermCounts['countOf'];
  figureOf: ConceptFigures['figureOf'];
  /** The concepts are not all counted, for the person's quota, and can be now. */
  quotaSpent: boolean;
  suggestions: Suggestions;
  closed: Closed;
  /** A conflict waits for its answer: the controls stay, and do nothing. */
  locked: boolean;
  /** The view is on screen. */
  visible: boolean;
  /** The concept that is open, if one is. */
  openId: string | null;
  onOpen: (id: string | null) => void;
  onEdit: StrategyDraft['edit'];
  onUnfinished: OnUnfinished;
}

export function ConceptList(props: ConceptListProps) {
  const {projectId, document, signs, page, saved, countOf, locked, openId, onOpen, onEdit, onUnfinished} = props;
  const canReview = page.can_review;
  const [added, setAdded] = useState<string | null>(null);
  const fullId = useId();
  // Two that would be one term show once, as first written.
  const keywords = page.keywords.filter(
    (text, index, all) => all.findIndex((other) => sameTerm({kind: 'word', text: other}, {kind: 'word', text})) === index,
  );
  const root = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  /** The concept that opens by an act of the person: its header is kept in sight. */
  const toShow = useRef<string | null>(null);
  // Before the screen is drawn, with the panel that closed gone already: nothing jumps.
  useLayoutEffect(() => {
    const id = toShow.current;
    toShow.current = null;
    if (id === null || id !== openId) return;
    const header = root.current?.querySelector<HTMLElement>('[data-concept-header][aria-expanded="true"]');
    if (header) scrollIntoPane(header, 'nearest');
  }, [openId]);
  const open = (id: string) => {
    toShow.current = id;
    onOpen(id);
  };
  /** What an answer arriving late is applied to: a lookup outlives the render that sent it. */
  const latest = useRef({document, onEdit});
  useEffect(() => {
    latest.current = {document, onEdit};
  });
  /** The offers to undo a removal: they go with the list, whose draft they would edit. */
  const offers = useRef(new Set<string>());
  useEffect(() => {
    const ids = offers.current;
    return () => ids.forEach((id) => toast.dismiss(id));
  }, []);

  const change: ChangeBlocks = (apply, from) => {
    const now = latest.current;
    const next = apply(now.document);
    // The draft says whether it took the edit: a conflict may be there before this list shows it.
    if (next === now.document || !now.onEdit(next, from)) return false;
    // A second edit before the next render is over this one, not in its place.
    latest.current = {...now, document: next};
    return true;
  };
  const add = (proposal: StrategyPageRead['concepts'][number] | null) => {
    const next = addConcept(document, proposal);
    if (next === document || !onEdit(next)) return;
    const {id} = next.concepts[next.concepts.length - 1];
    setAdded(id);
    open(id);
  };
  const offerUndo = (index: number) => {
    const concept = document.concepts[index];
    const followers = document.concepts.slice(index + 1).map((other) => other.id);
    const restore = (current: BlocksStrategy) => restoreConcept(current, concept, index, followers);
    const id = `strategy-concept-removed-${concept.id}`;
    offers.current.add(id);
    toast(fill(t('strategy', 'conceptRemoved'), {name: concept.name}), {
      id,
      duration: UNDO_MS,
      action: {
        label: t('strategy', 'undo'),
        onClick: (event) => {
          // It stays while it cannot be done: the line by the add controls says why.
          if (change(restore)) open(concept.id);
          else event.preventDefault();
        },
      },
    });
  };
  const remove = (index: number) => {
    if (!change((current) => removeConcept(current, document.concepts[index].id))) return;
    // One that comes back takes no focus.
    setAdded(null);
    if (document.concepts[index].terms.length > 0) offerUndo(index);
    const neighbour = index + 1 < document.concepts.length ? index + 1 : index - 1;
    const header = root.current?.querySelectorAll<HTMLElement>('[data-concept-header]')[neighbour];
    if (!header) {
      addButton.current?.focus();
      return;
    }
    // The pane alone moves, and only as `open` says.
    header.focus({preventScroll: true});
    open(document.concepts[neighbour].id);
  };
  const unused = page.concepts.filter(
    (proposal) => !document.concepts.some((concept) => concept.element === proposal.element),
  );
  const full = document.concepts.length >= MAX_CONCEPTS;
  // In the saved one too: what is counted is that.
  const comparable = canCompare(document) && canCompare(saved?.document ?? null);

  return (
    <div ref={root} className="grid max-w-[36em] gap-3">
      <ul>
        {document.concepts.map((concept, index) => (
          <li key={concept.id}>
            {index > 0 && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border/40" />
                {t('strategy', 'and')}
                <span className="h-px flex-1 bg-border/40" />
              </div>
            )}
            <ConceptBlock
              projectId={projectId}
              concept={concept}
              sign={signs[index]}
              open={concept.id === openId}
              onToggle={() => (concept.id === openId ? onOpen(null) : open(concept.id))}
              protocolText={page.concepts.find((p) => p.element === concept.element)?.description ?? ''}
              keywords={keywords}
              saved={saved}
              countOf={countOf}
              figure={props.figureOf(concept.id)}
              comparable={comparable && concept.terms.length > 0}
              suggestions={props.suggestions}
              closed={props.closed}
              canReview={canReview}
              locked={locked}
              visible={props.visible}
              autoFocus={added === concept.id}
              onChange={change}
              onRemove={() => remove(index)}
              onUnfinished={onUnfinished}
            />
          </li>
        ))}
      </ul>
      {canReview && (
        <>
          {/* Always there, so that what comes into it is read out. */}
          <p role="status" className="text-xs text-foreground empty:sr-only">
            {props.quotaSpent && t('strategy', 'countsQuota')}
          </p>
          {full && (
            <p id={fullId} className="text-xs text-muted-foreground">
              {fill(t('strategy', 'conceptsFull'), {n: MAX_CONCEPTS})}
            </p>
          )}
          <div>
            <Button
              ref={addButton}
              variant="outline"
              size="sm"
              disabled={locked || full}
              aria-describedby={full ? fullId : undefined}
              onClick={() => add(null)}
            >
              {t('strategy', 'addConcept')}
            </Button>
          </div>
          {unused.length > 0 && (
            <div className="grid gap-1">
              <p className="text-muted-foreground">{t('strategy', 'notUsed')}</p>
              <div className="flex flex-wrap gap-2">
                {unused.map((proposal) => {
                  const name = fill(t('strategy', 'use'), {name: proposal.name});
                  return (
                    <Choice
                      key={proposal.element}
                      text={proposal.name}
                      compact={name}
                      short={t('strategy', 'useShort')}
                      name={name}
                    >
                      {(face) => (
                        <Button
                          variant="ghost"
                          size="sm"
                          className="max-w-full"
                          disabled={locked || full}
                          aria-describedby={full ? fullId : undefined}
                          onClick={() => add(proposal)}
                          {...face}
                        />
                      )}
                    </Choice>
                  );
                })}
              </div>
            </div>
          )}
        </>
      )}
      {/* For who can review, the notice of the results pane says it, with what is sent. */}
      {!canReview && <p className="text-xs text-muted-foreground">{t('strategy', 'meshCredit')}</p>}
    </div>
  );
}
