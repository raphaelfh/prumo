/**
 * What the AI found in the open record, as its screen uses it. It is asked for only while Criteria is
 * open, once the person's answer is stored and no colleague's is waited for, or when they press Show now.
 * Under AI first it is asked for before the answer, and there is no Show now; so it is where the AI decided alone.
 * Nothing here answers a record or waits for one.
 */
import {useEffect, useRef, useState, type RefObject} from 'react';

import type {CriteriaFindings} from '@/components/screening/title/CriteriaView';
import {answerOf} from '@/hooks/screening/useKeyTerms';
import type {RecordTerms} from '@/hooks/screening/useRecordTerms';
import {useAiFindings, useAiResults} from '@/hooks/screening/useScreeningAi';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {scrollIntoPane} from '@/lib/runs/paneScroll';
import {foundCriteria} from '@/lib/screening/aiFindings';
import {resultState, unfitText} from '@/lib/screening/aiView';
import {announce} from '@/lib/screening/announce';
import {isAiFirst, whoDecides} from '@/lib/screening/home';
import {recordStatus} from '@/lib/screening/recordMode';
import {criterionRows, type CriterionRow} from '@/lib/screening/termMarks';
import type {ScreeningAiFindingsRead} from '@/services/screeningAiService';
import type {ScreeningAssignmentRead, ScreeningConfigRead} from '@/services/screeningService';

interface RecordAiOptions {
  projectId: string;
  config: ScreeningConfigRead;
  /** The AI reads this phase, and its results may be for this person. */
  hasMatch: boolean;
  /** Null until its text is there, and once its answer is on its way: another record may open. */
  read: ScreeningAssignmentRead | null;
  terms: RecordTerms;
  criteria: {
    lists: {inclusion: string[]; exclusion: string[]} | undefined;
    isOpen: boolean;
    open: () => void;
  };
  headingRef: RefObject<HTMLElement | null>;
}

/** The first lines of Criteria about it. */
type MatchTop = {is: 'offer'} | {is: 'failed'} | {is: 'says'; lines: string[]} | null;

export function useRecordAi({projectId, config, hasMatch, read, terms, criteria, headingRef}: RecordAiOptions) {
  const {isOpen} = criteria;
  const id = read?.id ?? null;
  const isShared = whoDecides(config).title_abstract === 'two_people';
  const status = read && recordStatus(read);
  const isAnswered = read !== null && read.my_decision !== null;
  /** Said of every record that waits, whether or not a colleague has answered. */
  const waitsForBoth = hasMatch && isShared && (status === 'to_screen' || status === 'waiting');
  const waitsForMe = hasMatch && !isShared && status === 'to_screen' && !isAnswered;
  /** What the AI found comes with the record. */
  const isFirst = waitsForMe && isAiFirst(config);
  const mayAsk = waitsForMe && !isFirst;

  const [askedIds, setAskedIds] = useState<ReadonlySet<string>>(() => new Set());
  const isAsked = mayAsk && id !== null && askedIds.has(id);
  /** Decided by the AI alone: what it found shows to whoever may answer over it, before they do. */
  const isAis = read?.outcome?.kind === 'ai' && config.can_review;
  const mayShow = hasMatch && (isAis || (isAnswered && status !== 'waiting'));
  let stands = read && isAnswered ? `${answerOf(read)}:${read.ruling_id ?? ''}` : null;
  if (isAis) stands = 'ai';
  const findings = useAiFindings({
    projectId,
    assignmentId: mayShow || isAsked || isFirst ? id : null,
    answer: stands,
    isOpen,
    showNow: isAsked,
    isFirst,
  });
  const result = useAiResults(
    projectId,
    mayShow && !isAis && id !== null && stands !== null ? [{id, answer: stands}] : [],
    hasMatch && isOpen,
  ).get(id ?? '');
  const found = findings.data && findings.data.state !== 'hidden' ? findings.data : null;
  const state = found && resultState(found);
  /** Nothing of it was sent, so nothing is marked. */
  const isMarked = isAsked && found !== null && found.state !== 'not_read';

  // Kept while Criteria is closed: the reason was read.
  const [served, setServed] = useState<{id: string | null; found: ScreeningAiFindingsRead} | null>(null);
  if (findings.data && served?.found !== findings.data) setServed({id, found: findings.data});

  const place = `${id}:${stands}`;
  const [light, setLight] = useState<{on: string; quote: string} | null>(null);
  if (light && light.on !== place) setLight(null);
  const byCriterion = found && read ? foundCriteria(found.findings, read.article) : [];
  const lit = byCriterion.flatMap(({quotes}) => quotes).find((quote) => quote.id === light?.quote) ?? null;
  const litId = lit?.id ?? null;
  useEffect(() => {
    if (litId === null) return;
    const words = document.querySelector<HTMLElement>('[data-ai-quote]');
    if (words) scrollIntoPane(words, 'center');
  }, [litId]);

  const onQuote = (quoteId: string) => {
    const quote = byCriterion.flatMap(({quotes}) => quotes).find((one) => one.id === quoteId);
    if (!quote?.place) return;
    const isOff = quoteId === litId;
    setLight(isOff ? null : {on: place, quote: quoteId});
    if (isOff) return;
    terms.unlight();
    announce(t('screeningAi', quote.place.source === 'title' ? 'inTitle' : 'inAbstract'));
  };
  /** By its number on the page: its first quote, or its key terms when it has none. */
  const onCriterion = (number: number) => {
    const row: CriterionRow | undefined = criteria.lists && criterionRows(criteria.lists)[number - 1];
    const of = row && byCriterion.find(({side, text}) => side === row.side && text === row.text);
    const first = of?.quotes.find((quote) => quote.place !== null);
    if (first) onQuote(first.id);
    else {
      setLight(null);
      terms.onCriterion(number);
    }
  };

  let said: string | null = null;
  if (isAsked && findings.isError) said = t('screeningAi', 'notLoaded');
  else if (isAsked && found) {
    const {match} = found;
    const words = match === null || match === undefined ? state : fill(t('screeningAi', 'saidNow'), {match});
    said = [words, isMarked ? t('screeningAi', 'seenBefore') : null].filter((part) => part !== null).join(' ');
  }
  const toldRef = useRef<string | null>(null);
  useEffect(() => {
    if (said === null || toldRef.current === `${id}:${said}`) return;
    toldRef.current = `${id}:${said}`;
    announce(said);
  }, [id, said]);

  const buttonRef = useRef<HTMLButtonElement>(null);
  /** `R` opened Criteria: the button there takes the focus, and the next press is its own. */
  const goesToButton = useRef(false);
  useEffect(() => {
    if (!isOpen || !goesToButton.current) return;
    goesToButton.current = false;
    buttonRef.current?.focus();
  }, [isOpen]);
  const isOffered = mayAsk && !isAsked;
  const showNow = () => {
    if (id === null || !isOffered) return;
    setAskedIds((previous) => new Set(previous).add(id));
    // The button goes.
    headingRef.current?.focus();
  };
  const openAtButton = () => {
    goesToButton.current = true;
    criteria.open();
  };

  let top: MatchTop = null;
  if (waitsForBoth) top = {is: 'says', lines: [t('screeningAi', 'whenBoth')]};
  else if (isOffered) top = {is: 'offer'};
  else if (findings.isError) top = {is: 'failed'};
  // The button is gone, so the press needs a sign. Under AI first an answer does not wait for it.
  else if ((isAsked || (isFirst && isOpen)) && findings.isPending) top = {is: 'says', lines: [t('screeningAi', 'loading')]};
  else if (found) {
    const canAnswer = isFirst && found.state === 'not_read' ? `${state} ${t('screeningAi', 'answerNow')}` : state;
    const lines = [canAnswer, isMarked ? t('screeningAi', 'willBeMarked') : null].filter((line) => line !== null);
    if (lines.length > 0) top = {is: 'says', lines};
  }

  const criteriaFindings: CriteriaFindings | undefined =
    byCriterion.length > 0 ? {criteria: byCriterion, lit: litId, onQuote} : undefined;
  return {
    /** `R`. Left out where there is nothing to ask for. */
    onShowNow: isOffered ? (isOpen ? showNow : openAtButton) : undefined,
    showNow,
    buttonRef,
    top,
    retry: () => void findings.refetch(),
    found,
    result,
    findings: criteriaFindings,
    onCriterion,
    /** What it does to the text of the record. */
    light: {quote: lit?.place ?? null, isGrey: criteriaFindings !== undefined},
    /** The way to settle the record, where the AI put it in To resolve. */
    settle: hasMatch && served !== null && served.id === id ? (served.found.settle ?? null) : null,
    why: unfitText(result?.unfit),
  };
}

export type RecordAi = ReturnType<typeof useRecordAi>;
