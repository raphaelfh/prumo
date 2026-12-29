/**
 * The records of a phase under the filter that was chosen. Its columns follow the filter: what is left to screen has
 * neither an answer nor a match. A viewer reads the outcome in place of an own answer.
 *
 * The AI match is asked for only once the person chose Answered or All, and only of rows in sight that they answered,
 * with nobody waited for: what is asked for counts as shown. An unanswered row has an empty cell, and none has a colour of the AI. A click opens the record,
 * and never answers it.
 */
import {useState} from 'react';

import {useAiResults} from '@/hooks/screening/useScreeningAi';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {criterionOfAi} from '@/lib/screening/aiDecides';
import {resultState} from '@/lib/screening/aiView';
import {isAiMatchOn} from '@/lib/screening/home';
import type {Show} from '@/lib/screening/place';
import {prismaSourceLabel} from '@/lib/screening/prismaSource';
import {recordName} from '@/lib/screening/recordMeta';
import {isReadOnly} from '@/lib/screening/records';
import {cn} from '@/lib/utils';
import type {ScreeningConfigRead, ScreeningPhase, ScreeningRecordRow} from '@/services/screeningService';

import {AiDecided} from '../ai/AiDecided';
import {MatchFigure} from '../ai/MatchFigure';
import {queueFlagLabel, RECORD_STATUS_LABEL} from '../RecordStatusChip';
import {decisionLabel} from '../ScreeningParts';
import {AnswerMark} from './AnswerMark';
import {answeredRow} from './RecordFrame';
import {RecordRows, type Checks, type RecordColumn} from './RecordRows';

/** What one request takes. */
const MOST_RESULTS = 100;

/** The reason that goes with what `Answered` shows, at full text. */
function reasonOf(row: ScreeningRecordRow, viewer: boolean): string | null {
  if (row.phase !== 'full_text') return null;
  return viewer ? row.outcome_exclusion_reason : row.my_exclusion_reason;
}

/** What became of a record I answered, where that is not my answer itself. */
function afterMine(row: ScreeningRecordRow): string | null {
  if (row.my_decision === null) return null;
  if (row.status === 'waiting') return t('screeningLists', 'waitsForSecond');
  if (row.status === 'conflict') return t('screening', RECORD_STATUS_LABEL.conflict);
  return row.outcome && row.outcome !== row.my_decision
    ? fill(t('screeningLists', 'outcomeIs'), {outcome: decisionLabel(row.outcome)})
    : null;
}

/** My answer; a viewer reads the outcome. The AI's own decision stands for everybody. Without one, why the record is where it is. */
function Answered({row, viewer}: {row: ScreeningRecordRow; viewer: boolean}) {
  if (row.outcome_kind === 'ai' && row.outcome) return <AiDecided decision={row.outcome} />;
  const answer = viewer ? row.outcome : row.my_decision;
  if (answer) {
    return (
      <span className="flex items-center gap-1 whitespace-nowrap text-foreground">
        <AnswerMark answer={answer} />
        {decisionLabel(answer)}
      </span>
    );
  }
  const flag = queueFlagLabel(row.status, row.held_as_duplicate, row.selected_elsewhere);
  // A reviewer's empty cell is a record still to answer, or one that needs no answer of theirs.
  const why = flag ?? (viewer ? RECORD_STATUS_LABEL[row.status] : null);
  return why ? <span className="text-muted-foreground">{t('screening', why)}</span> : null;
}

const sourceOf = (row: ScreeningRecordRow) =>
  row.ingestion_source ? prismaSourceLabel(row.ingestion_source) : null;

interface RecordsTableProps {
  /** What Back returns to. */
  memory: string;
  phase: ScreeningPhase;
  projectId: string;
  config: ScreeningConfigRead;
  show: Show;
  /** The person chose that filter, and did not only come upon it. */
  isChosen: boolean;
  /** In the order they stand in. */
  rows: ScreeningRecordRow[];
  headings?: ReadonlyMap<string, string>;
  checks: Checks;
  onOpen: (row: ScreeningRecordRow) => void;
}

export function RecordsTable({memory, phase, projectId, config, show, isChosen, rows, headings, checks, onOpen}: RecordsTableProps) {
  const viewer = isReadOnly(config);
  const isFullText = phase === 'full_text';
  const hasAnswers = show !== 'to_screen';
  // Of what only the AI decided the criterion stands here; the match waits on the record.
  const hasMatch = isChosen && (show === 'answered' || show === 'all') && !isFullText && isAiMatchOn(config) && config.can_review;
  const [seenIds, setSeenIds] = useState<readonly string[]>([]);
  const seen = new Set(seenIds);
  const matches = useAiResults(
    projectId,
    rows
      .filter((row) => seen.has(row.assignment_id) && row.my_decision !== null && row.status !== 'waiting')
      .slice(0, MOST_RESULTS)
      .map(answeredRow),
    hasMatch,
  );
  const matchOf = (row: ScreeningRecordRow, isNamed = false) => {
    const result = matches.get(row.assignment_id);
    if (!result) return null;
    if (result.state === 'shown' && typeof result.match === 'number') {
      return <MatchFigure match={result.match} aboveLine={result.above_line ?? null} isNamed={isNamed} />;
    }
    const state = resultState(result);
    return state && <span className="text-[13px] text-muted-foreground">{state}</span>;
  };

  const hasAiDecided = rows.some((row) => row.outcome_kind === 'ai');
  let answerHeader: 'columnOutcome' | 'columnDecision' | 'columnAnswer' = 'columnAnswer';
  if (viewer) answerHeader = 'columnOutcome';
  else if (hasAiDecided) answerHeader = 'columnDecision';

  // The title is what a row is found by: the other columns come as the list widens.
  const columns: RecordColumn[] = [
    {
      header: t('screeningLists', 'columnYear'),
      className: 'hidden w-[64px] tabular-nums text-muted-foreground @md:table-cell',
      cell: (row) => row.publication_year,
    },
  ];
  if (show === 'all') {
    columns.push({
      header: t('screeningLists', 'columnSource'),
      className: cn('hidden w-[120px] truncate text-muted-foreground', isFullText ? '@4xl:table-cell' : '@2xl:table-cell'),
      cell: sourceOf,
    });
  }
  if (isFullText) {
    columns.push({
      header: t('screening', 'columnPdf'),
      className: 'hidden w-[80px] text-muted-foreground @2xl:table-cell',
      cell: (row) => t('screening', row.has_pdf ? 'pdfAttached' : 'pdfMissing'),
    });
  }
  if (hasAnswers) {
    columns.push({
      header: t('screeningLists', answerHeader),
      className: isFullText ? 'w-[136px] @2xl:w-[180px] @4xl:w-[220px]' : 'w-[136px] @2xl:w-[200px]',
      cell: (row) => (
        <>
          <Answered row={row} viewer={viewer} />
          <Under row={row} config={config} />
        </>
      ),
    });
  }
  if (hasMatch) {
    columns.push({header: t('screeningAi', 'title'), className: 'w-[136px] @2xl:w-[180px]', cell: (row) => matchOf(row)});
  }

  return (
    <RecordRows
      memory={memory}
      rows={rows}
      headings={headings}
      subtitle={(row) => {
        const about = [row.first_author, row.journal_title].filter(Boolean).join(' · ');
        return isFullText ? (
          <span className="flex gap-2">
            {about && <span className="truncate">{about}</span>}
            <span className="shrink-0 @2xl:hidden">{t('screeningLists', row.has_pdf ? 'cardPdf' : 'cardNoPdf')}</span>
          </span>
        ) : (
          about
        );
      }}
      columns={columns}
      card={(row) => ({
        body: (
          <>
            <span className="truncate text-[13px] text-muted-foreground">
              {row.first_author ? recordName(row.first_author, row.publication_year, row.title) : row.publication_year}
            </span>
            {hasMatch && matchOf(row, true)}
            {hasAnswers && <Under row={row} config={config} />}
            {isFullText && (
              <span className="text-[13px] text-muted-foreground">
                {t('screeningLists', row.has_pdf ? 'cardPdf' : 'cardNoPdf')}
              </span>
            )}
          </>
        ),
        aside: hasAnswers && (
          <span className="shrink-0 text-[13px]">
            <Answered row={row} viewer={viewer} />
          </span>
        ),
      })}
      checks={checks}
      onOpen={onOpen}
      onSeen={hasMatch ? setSeenIds : undefined}
    />
  );
}

/** Under an answer: its reason, or the criterion the AI excluded by, and what became of the record. */
function Under({row, config}: {row: ScreeningRecordRow; config: ScreeningConfigRead}) {
  const viewer = isReadOnly(config);
  return [criterionOfAi(row, config), reasonOf(row, viewer), viewer ? null : afterMine(row)].map(
    (text) =>
      text && (
        <span key={text} className="block truncate text-[13px] text-muted-foreground">
          {text}
        </span>
      ),
  );
}
