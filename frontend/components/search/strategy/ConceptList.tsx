/**
 * The concepts of a strategy, joined by AND, with what the protocol offers: the
 * concepts not used and its keywords, each of which goes in by a press.
 */
import {useEffect, useId, useRef, useState} from 'react';
import {toast} from 'sonner';

import {Choice} from '@/components/search/strategy/Choice';
import {ConceptBlock, type ChangeBlocks} from '@/components/search/strategy/ConceptBlock';
import type {Closed} from '@/components/search/strategy/SuggestTerms';
import {ViewMenu} from '@/components/search/strategy/ViewMenu';
import {Button} from '@/components/ui/button';
import {DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import type {Suggestions} from '@/hooks/search/useSuggestions';
import type {TermCounts} from '@/hooks/search/useTermCounts';
import type {OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {
  addConcept,
  addTerm,
  collapse,
  MAX_CONCEPTS,
  MAX_TERMS,
  removeConcept,
  restoreConcept,
  termProblem,
  termProblemMessage,
  type BlocksStrategy,
} from '@/lib/search/strategyDocument';
import type {StrategyPageRead} from '@/services/strategyService';

/** Longer than a plain message: it holds the way back. */
const UNDO_MS = 10_000;

interface ConceptListProps {
  projectId: string;
  document: BlocksStrategy;
  page: StrategyPageRead;
  saved: StrategyDraft['saved'];
  countOf: TermCounts['countOf'];
  suggestions: Suggestions;
  closed: Closed;
  /** A conflict waits for its answer: the controls stay, and do nothing. */
  locked: boolean;
  /** The view is on screen. */
  visible: boolean;
  onEdit: StrategyDraft['edit'];
  onUnfinished: OnUnfinished;
}

export function ConceptList(props: ConceptListProps) {
  const {projectId, document, page, saved, countOf, locked, visible, onEdit, onUnfinished} = props;
  const canReview = page.can_review;
  const [added, setAdded] = useState<string | null>(null);
  const [refused, setRefused] = useState<ReturnType<typeof termProblem>>(null);
  const fullId = useId();
  const root = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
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
    if (next === document) return;
    setAdded(next.concepts[next.concepts.length - 1].id);
    onEdit(next);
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
          if (!change(restore)) event.preventDefault();
        },
      },
    });
  };
  const remove = (index: number) => {
    const names = root.current?.querySelectorAll<HTMLElement>('[data-concept-name]');
    const neighbour = index + 1 < document.concepts.length ? index + 1 : index - 1;
    (names?.[neighbour] ?? addButton.current)?.focus();
    if (document.concepts[index].terms.length > 0) offerUndo(index);
    change((current) => removeConcept(current, document.concepts[index].id));
  };
  const addKeyword = (keyword: string, conceptId: string) => {
    const problem = termProblem(keyword, 'word');
    setRefused(problem);
    if (!problem) change((current) => addTerm(current, conceptId, {kind: 'word', text: collapse(keyword)}));
  };

  const unused = page.concepts.filter(
    (proposal) => !document.concepts.some((concept) => concept.element === proposal.element),
  );
  const full = document.concepts.length >= MAX_CONCEPTS;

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
              protocolText={page.concepts.find((p) => p.element === concept.element)?.description ?? ''}
              saved={saved}
              countOf={countOf}
              suggestions={props.suggestions}
              closed={props.closed}
              canReview={canReview}
              locked={locked}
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
              <div className="flex flex-wrap gap-1">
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
          {page.keywords.length > 0 && (
            <div className="grid gap-1">
              <p className="text-muted-foreground">{t('strategy', 'keywords')}</p>
              <div className="flex flex-wrap gap-1">
                {[...new Set(page.keywords)].map((keyword) => {
                  const name = fill(t('strategy', 'addKeywordTo'), {keyword});
                  return (
                    <ViewMenu key={keyword} visible={visible}>
                      <Choice text={keyword} compact={keyword} short={t('strategy', 'add')} name={name}>
                        {(face) => (
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="outline"
                              size="xs"
                              className="max-w-full"
                              disabled={locked || document.concepts.length === 0}
                              {...face}
                              aria-label={name}
                            />
                          </DropdownMenuTrigger>
                        )}
                      </Choice>
                      {/* Drawn outside the view: it does not inherit its wrapping. */}
                      <DropdownMenuContent align="start" className="wrap-anywhere">
                        {document.concepts.map((concept) => (
                          <DropdownMenuItem
                            key={concept.id}
                            className="flex-col items-start"
                            disabled={concept.terms.length >= MAX_TERMS}
                            onSelect={() => addKeyword(keyword, concept.id)}
                          >
                            {concept.name}
                            {concept.terms.length >= MAX_TERMS && (
                              <span className="text-xs">{fill(t('strategy', 'termsFull'), {n: MAX_TERMS})}</span>
                            )}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </ViewMenu>
                  );
                })}
              </div>
              {refused && (
                <p role="alert" className="text-destructive">
                  {termProblemMessage(refused)}
                </p>
              )}
            </div>
          )}
          <p className="text-xs text-muted-foreground">{t('strategy', 'sentTo')}</p>
        </>
      )}
      <p className="text-xs text-muted-foreground">{t('strategy', 'meshCredit')}</p>
    </div>
  );
}
