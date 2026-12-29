/**
 * The key terms of the open record as its screen uses them: what is underlined, which criterion is
 * lit, and what the line above the bar says. Nothing here answers a record or waits for one.
 *
 * The criteria on the page and those of the terms are two reads. Where they are of two protocols
 * a row without a partner has no terms, and both are read once more.
 */
import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, useState} from 'react';

import type {ScreeningCriteria} from '@/components/screening/title/CriteriaView';
import {useAuth} from '@/contexts/AuthContext';
import {answerOf, useKeyTerms} from '@/hooks/screening/useKeyTerms';
import {useTermPanel} from '@/hooks/screening/useTermPanel';
import {screeningKeys} from '@/lib/query-keys/screening';
import {scrollIntoPane} from '@/lib/runs/paneScroll';
import {abstractTexts} from '@/lib/screening/abstract';
import {announce} from '@/lib/screening/announce';
import {criterionRows, protocolsDiffer, termsInRecord, type CriterionRow} from '@/lib/screening/termMarks';
import {endSelectHint, toggleMarks, useMarksShown, useSelectHint} from '@/lib/screening/termSettings';
import type {TermTarget} from '@/lib/screening/termTargets';
import {criterionText} from '@/lib/screening/termTexts';
import type {ScreeningAssignmentRead} from '@/services/screeningService';

interface RecordTermsOptions {
  projectId: string;
  /** Undefined until the list and the config are read. */
  criteria: ScreeningCriteria | undefined;
  /** Null until its text is there. */
  read: ScreeningAssignmentRead | null;
  /** The next records of the queue, whose terms are read ahead. */
  ahead?: readonly {id: string}[];
}

export function useRecordTerms({projectId, criteria, read, ahead}: RecordTermsOptions) {
  const queryClient = useQueryClient();
  const {user} = useAuth();
  const userId = user?.id ?? '';
  const shown = useMarksShown(userId);
  const query = useKeyTerms(projectId, read, ahead);
  const {data} = query;
  const recordId = read?.id;
  const rows = criteria ? criterionRows(criteria) : [];
  const panel = useTermPanel({
    projectId,
    place: read && {assignmentId: read.id, key: `${read.id}:${answerOf(read)}`, isAnswered: read.my_decision !== null},
    query,
    rows,
  });
  const {read: terms, note, dropNote, isUnread, targets} = panel;
  const found =
    read && terms ? termsInRecord([read.article.title, ...abstractTexts(read.article.abstract)], terms) : null;
  const canAdd = terms?.can_add === true;
  const hint = useSelectHint(userId, (canAdd && recordId) || null);

  const [lit, setLit] = useState<CriterionRow | null>(null);
  /** The line about it: it goes before the light does. */
  const [isSaid, setSaid] = useState(false);
  const [seen, setSeen] = useState(recordId);
  if (seen !== recordId) {
    setSeen(recordId);
    setLit(null);
    setSaid(false);
    dropNote();
  }

  const ofLit = lit && found && found.of(lit.side, lit.text);
  const litText = lit && criterionText(lit.number, ofLit, isUnread);
  useEffect(() => {
    if (lit && litText) announce(litText);
  }, [lit, litText]);

  /** Where the page itself scrolled its boxes to. */
  const settledRef = useRef(new Map<EventTarget, number>());
  const isFound = Boolean(ofLit?.places);
  useEffect(() => {
    const settled = new Map<EventTarget, number>();
    settledRef.current = settled;
    const first = lit && isFound ? document.querySelector<HTMLElement>('[data-key-term="lit"]') : null;
    if (!first) return;
    scrollIntoPane(first, 'center');
    for (let box = first.parentElement; box; box = box.parentElement) settled.set(box, box.scrollTop);
  }, [lit, isFound]);
  const isOwnScroll = (box: EventTarget | null) =>
    box instanceof Element && settledRef.current.get(box) === box.scrollTop;

  const differs = data && criteria ? protocolsDiffer(rows, data) : null;
  const askedRef = useRef<string | null>(null);
  useEffect(() => {
    if (differs === null || askedRef.current === differs) return;
    askedRef.current = differs;
    const reads = [screeningKeys.config(projectId), screeningKeys.records(projectId), screeningKeys.terms(projectId)];
    reads.forEach((queryKey) => void queryClient.invalidateQueries({queryKey}));
  }, [differs, projectId, queryClient]);

  const onAdd = (text: string, target: TermTarget) => {
    setSaid(false);
    endSelectHint(userId);
    panel.add(text, target);
  };
  return {
    found,
    isUnread,
    drawn: found && {marks: found.marks, shown, lit: ofLit?.id ?? null, hint},
    toggleMarks: () => toggleMarks(userId),
    lit,
    /** A quote of the AI is lit now. */
    unlight: () => {
      setLit(null);
      setSaid(false);
    },
    /** By its number on the page. The same one again turns the light off. */
    onCriterion: (number: number) => {
      const row = rows[number - 1];
      if (!row) return;
      const isOff = lit?.side === row.side && lit.text === row.text;
      setLit(isOff ? null : row);
      setSaid(!isOff);
      dropNote();
    },
    /** One line at a time: what a write says, else the lit criterion, which Criteria says too. */
    line: note ?? (isSaid && litText ? {text: litText} : null),
    /** Only Criteria can stand in for the line about the lit criterion. */
    isInCriteria: note === null,
    dismiss: () => {
      setSaid(false);
      dropNote();
    },
    targets,
    onAdd,
    /** For the Key terms view. */
    panel: {...panel, add: onAdd},
    isOwnScroll,
  };
}

export type RecordTerms = ReturnType<typeof useRecordTerms>;
