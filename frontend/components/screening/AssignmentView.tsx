/**
 * The full-text record panel's body for a record: the assignment read decides
 * what the caller may do. A reviewer the record awaits answers here, and so does
 * one who may change their answer (`can_change`, drawn with the recorded-choice
 * ring); somebody who may record what was agreed (`can_resolve`) gets the ruling
 * form, unless they can still just answer again. Everything else is read-only and
 * renders `peer_decisions` and `outcome` exactly as the API returns them
 * (blindness is the server's). All of it is the pane of `FullTextRecordView`, beside
 * the report. Answers, rulings and undo never run at the same time.
 */
import {useIsMutating, useQueryClient} from '@tanstack/react-query';
import {useEffect, useRef, type ReactNode} from 'react';
import {toast} from 'sonner';

import {ErrorState} from '@/components/patterns/ErrorState';
import {useScreeningAssignment} from '@/hooks/screening/useScreeningAssignment';
import {useArbitrate, useDecide} from '@/hooks/screening/useScreeningMutations';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {screeningKeys} from '@/lib/query-keys/screening';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {isReadOnly} from '@/lib/screening/records';
import type {
  ScreeningArbitrationCreate,
  ScreeningAssignmentRead,
  ScreeningConfigRead,
  ScreeningDecisionCreate,
  ScreeningRecordRow,
} from '@/services/screeningService';

import {ConflictRulingForm} from './ConflictRulingForm';
import type {ScreeningCriteria} from './title/CriteriaView';
import {useDecisionNoteForm} from './DecisionNote';
import {FullTextDecisionPane} from './FullTextDecisionPane';
import {FullTextRecordView} from './FullTextRecordView';
import {decisionLabel, LoadingState} from './ScreeningParts';

const OUTCOME_KIND_LABEL = {
  solo: 'outcomeSolo',
  consensus: 'outcomeConsensus',
  arbitrated: 'outcomeArbitrated',
} as const;

function Section({title, children}: {title: string; children: ReactNode}) {
  return (
    <section className="flex flex-col gap-1.5 border-t border-border/40 pt-3">
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}

function DecisionLine({
  decision,
  reason,
  children,
}: {
  decision: ScreeningDecisionCreate['decision'];
  reason: string | null;
  children?: ReactNode;
}) {
  return (
    <p className="flex flex-wrap items-baseline gap-x-2 text-[13px] text-foreground">
      {children}
      <span className="font-medium">{decisionLabel(decision)}</span>
      {reason && <span className="text-muted-foreground">{reason}</span>}
    </p>
  );
}

function OutcomeSection({outcome}: {outcome: NonNullable<ScreeningAssignmentRead['outcome']>}) {
  return (
    <Section title={t('screening', 'outcomeTitle')}>
      <DecisionLine decision={outcome.decision} reason={outcome.exclusion_reason}>
        <span className="text-muted-foreground">{t('screening', OUTCOME_KIND_LABEL[outcome.kind])}</span>
      </DecisionLine>
      {outcome.reasons_differ && <p className="text-xs text-muted-foreground">{t('screening', 'reasonsDiffer')}</p>}
    </Section>
  );
}

/** The caller's decision, the outcome and the peers, as the API returns them. */
function AssignmentDecisions({read}: {read: ScreeningAssignmentRead}) {
  const {outcome, my_decision, peer_decisions} = read;
  return (
    <>
      {my_decision && (
        <Section title={t('screening', 'yourDecision')}>
          <DecisionLine decision={my_decision.decision} reason={my_decision.exclusion_reason} />
        </Section>
      )}
      {outcome && <OutcomeSection outcome={outcome} />}
      {peer_decisions.length > 0 && (
        <Section title={t('screening', 'peerDecisionsTitle')}>
          <ul className="flex flex-col gap-1">
            {peer_decisions.map((peer) => (
              <li key={peer.id}>
                <DecisionLine decision={peer.decision} reason={peer.exclusion_reason}>
                  <span className="text-muted-foreground">{peer.reviewer_name ?? t('screening', 'peerUnnamed')}</span>
                </DecisionLine>
              </li>
            ))}
          </ul>
        </Section>
      )}
    </>
  );
}

/** The record is gone from this phase for the caller (deleted, moved, or refused). */
function isNotInPhase(error: unknown, statuses: readonly number[]): boolean {
  return error instanceof ApiError && statuses.includes(error.status);
}

interface AssignmentViewProps {
  assignmentId: string;
  row: ScreeningRecordRow;
  config: ScreeningConfigRead;
  criteria: ScreeningCriteria;
  /** The workspace's controlled shell state: the report splits beside the pane. */
  maximized: boolean;
  onDecided: (row: ScreeningRecordRow) => void;
  onNotInPhase: () => void;
  onHeadingFocused?: () => void;
}

export function AssignmentView({
  assignmentId,
  row,
  config,
  criteria,
  maximized,
  onDecided,
  onNotInPhase,
  onHeadingFocused,
}: AssignmentViewProps) {
  const query = useScreeningAssignment(assignmentId);
  const projectId = query.data?.project_id ?? '';
  const decide = useDecide(projectId);
  const arbitrate = useArbitrate(projectId);
  // Before the early returns; the panel keys this view by assignment, so another record starts blank.
  const noteForm = useDecisionNoteForm();
  const queryClient = useQueryClient();
  const answerKey = screeningKeys.answer(projectId);
  const busy = useIsMutating({mutationKey: answerKey}) > 0;
  // `busy` reaches the buttons only after a re-render; two keys pressed before it
  // would both post, so the writes ask the cache itself.
  const running = () => queryClient.isMutating({mutationKey: answerKey}) > 0;
  const readGone = query.isError && isNotInPhase(query.error, [403, 404]);

  useEffect(() => {
    if (readGone) onNotInPhase();
  }, [readGone, onNotInPhase]);

  // Every commit: the heading is not there until the read is. After the layout
  // effects, so the shell's own focus on an opening panel does not take it back.
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!onHeadingFocused || !headingRef.current) return;
    headingRef.current.focus();
    onHeadingFocused();
  });

  if (query.isPending || readGone) return <LoadingState />;
  if (query.isError) {
    return (
      <ErrorState
        title={t('screening', 'loadErrorTitle')}
        message={screeningErrorMessage(query.error)}
        onRetry={() => void query.refetch()}
      />
    );
  }

  const read = query.data;
  const onWriteError = (error: Error) => {
    if (isNotInPhase(error, [404])) onNotInPhase();
    else toast.error(screeningErrorMessage(error));
  };

  const changing = read.can_change;
  const canDecide = changing || (config.can_review && read.status === 'awaiting_me');
  const canRule = read.can_resolve;
  // "PDF found later": the outcome says the report was not retrieved.
  const foundLater = canRule && read.outcome?.decision === 'not_retrieved';
  const recorded = changing ? read.my_decision?.decision : null;
  const recordedReason = changing ? read.my_decision?.exclusion_reason : null;

  const onDecide = (body: ScreeningDecisionCreate) => {
    if (running()) return;
    const rationale = noteForm.getValues('note').trim();
    decide.mutate(
      {assignmentId, body: rationale ? {...body, rationale} : body},
      {
        onSuccess: () => {
          noteForm.reset();
          if (changing) toast.success(t('screening', 'changedTo').replace('{{decision}}', decisionLabel(body.decision)));
          onDecided(row);
        },
        onError: onWriteError,
      },
    );
  };

  const onRule = (body: ScreeningArbitrationCreate) => {
    if (running()) return;
    arbitrate.mutate(
      {assignmentId, body},
      {
        onSuccess: () => toast.success(t('screening', 'rulingSaved')),
        onError: onWriteError,
      },
    );
  };

  const rulingTitle = foundLater ? 'pdfFoundLater' : read.outcome ? 'changeAgreedTitle' : 'answersTitle';
  const pane = canDecide ? (
    <FullTextDecisionPane
      row={row}
      reasons={read.exclusion_reasons}
      busy={busy}
      recorded={recorded}
      recordedReason={recordedReason}
      noteForm={noteForm}
      onDecide={onDecide}
    />
  ) : canRule ? (
    <div className="flex flex-col gap-3">
      {read.outcome && <OutcomeSection outcome={read.outcome} />}
      {read.copies_differ && <p className="text-[13px] text-foreground">{t('screening', 'copiesDiffer')}</p>}
      <Section title={t('screening', rulingTitle)}>
        <ConflictRulingForm read={read} busy={busy} onRule={onRule} />
      </Section>
    </div>
  ) : read.my_decision || read.outcome || read.peer_decisions.length > 0 ? (
    <AssignmentDecisions read={read} />
  ) : null;
  return (
    <FullTextRecordView
      projectId={read.project_id}
      row={row}
      read={read}
      criteria={criteria}
      maximized={maximized}
      readOnly={isReadOnly(config)}
      decisionPane={pane}
      headingRef={headingRef}
    />
  );
}
