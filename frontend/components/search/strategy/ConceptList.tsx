/**
 * The concepts of a strategy, joined by AND, with what the protocol offers: the
 * concepts not used and its keywords, each of which goes in by a press.
 */
import {useEffect, useRef, useState} from 'react';

import {ConceptBlock, type ChangeBlocks} from '@/components/search/strategy/ConceptBlock';
import {Button} from '@/components/ui/button';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {
  addConcept,
  addTerm,
  collapse,
  MAX_CONCEPTS,
  MAX_TERMS,
  removeConcept,
  termProblem,
  type BlocksStrategy,
} from '@/lib/search/strategyDocument';
import type {StrategyPageRead} from '@/services/strategyService';

interface ConceptListProps {
  projectId: string;
  document: BlocksStrategy;
  page: StrategyPageRead;
  saved: StrategyDraft['saved'];
  /** A conflict waits for its answer: the controls stay, and do nothing. */
  locked: boolean;
  onEdit: StrategyDraft['edit'];
}

export function ConceptList({projectId, document, page, saved, locked, onEdit}: ConceptListProps) {
  const canReview = page.can_review;
  const [added, setAdded] = useState<string | null>(null);
  const [refused, setRefused] = useState<'termLong' | 'termCharacters' | 'termEmpty' | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  /** What an answer arriving late is applied to: a lookup outlives the render that sent it. */
  const latest = useRef({document, onEdit});
  useEffect(() => {
    latest.current = {document, onEdit};
  });

  const change: ChangeBlocks = (apply, from) => {
    const next = apply(latest.current.document);
    if (next !== latest.current.document) latest.current.onEdit(next, from);
  };
  const add = (proposal: StrategyPageRead['concepts'][number] | null) => {
    const next = addConcept(document, proposal);
    if (next === document) return;
    setAdded(next.concepts[next.concepts.length - 1].id);
    onEdit(next);
  };
  const remove = (index: number) => {
    const names = root.current?.querySelectorAll<HTMLElement>('[data-concept-name]');
    const neighbour = index + 1 < document.concepts.length ? index + 1 : index - 1;
    (names?.[neighbour] ?? addButton.current)?.focus();
    change((current) => removeConcept(current, document.concepts[index].id));
  };
  const addKeyword = (keyword: string, conceptId: string) => {
    const problem = termProblem(keyword, 'word');
    setRefused(
      problem === 'long' ? 'termLong' : problem === 'empty' ? 'termEmpty' : problem ? 'termCharacters' : null,
    );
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
              canReview={canReview}
              locked={locked}
              autoFocus={added === concept.id}
              onChange={change}
              onRemove={() => remove(index)}
            />
          </li>
        ))}
      </ul>
      {canReview && (
        <>
          <div>
            <Button ref={addButton} variant="outline" size="sm" disabled={locked || full} onClick={() => add(null)}>
              {t('strategy', 'addConcept')}
            </Button>
          </div>
          {unused.length > 0 && (
            <div className="grid gap-1">
              <p className="text-muted-foreground">{t('strategy', 'notUsed')}</p>
              <div className="flex flex-wrap gap-1">
                {unused.map((proposal) => (
                  <Button
                    key={proposal.element}
                    variant="ghost"
                    size="sm"
                    disabled={locked || full}
                    onClick={() => add(proposal)}
                  >
                    {fill(t('strategy', 'use'), {name: proposal.name})}
                  </Button>
                ))}
              </div>
            </div>
          )}
          {page.keywords.length > 0 && (
            <div className="grid gap-1">
              <p className="text-muted-foreground">{t('strategy', 'keywords')}</p>
              <div className="flex flex-wrap gap-1">
                {[...new Set(page.keywords)].map((keyword) => (
                  <DropdownMenu key={keyword}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="outline"
                        size="xs"
                        aria-label={fill(t('strategy', 'addKeywordTo'), {keyword})}
                        disabled={locked || document.concepts.length === 0}
                      >
                        {keyword}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start">
                      {document.concepts.map((concept) => (
                        <DropdownMenuItem
                          key={concept.id}
                          disabled={concept.terms.length >= MAX_TERMS}
                          onSelect={() => addKeyword(keyword, concept.id)}
                        >
                          {concept.name}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ))}
              </div>
              {refused && (
                <p role="alert" className="text-destructive">
                  {t('strategy', refused)}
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
