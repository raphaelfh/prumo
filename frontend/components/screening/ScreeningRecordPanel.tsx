/**
 * A screening workspace's side panel: the selected record. No row → the
 * placeholder; otherwise the assignment-backed body (`AssignmentView`), keyed by
 * assignment so a record change resets its in-flight and ruling state.
 */
import {t} from '@/lib/copy';
import type {ScreeningConfigRead, ScreeningPhase, ScreeningRecordRow} from '@/services/screeningService';

import {AssignmentView} from './AssignmentView';
import type {ScreeningCriteria} from './CriteriaPanel';
import {Notice} from './ScreeningParts';

export interface ScreeningRecordPanelProps {
  /** `null` → the placeholder. */
  row: ScreeningRecordRow | null;
  config: ScreeningConfigRead;
  phase: ScreeningPhase;
  /** The protocol criteria, shown beside a record (never on the placeholder). */
  criteria: ScreeningCriteria;
  /** The workspace's controlled shell state: the criteria rail over the disclosure; at full text the PDF beside the pane. */
  maximized: boolean;
  /** After a successful decision (auto-advance and the announcement are the caller's). */
  onDecided: (row: ScreeningRecordRow) => void;
  /** 403/404 on the assignment read, or 404 from decide/arbitrate: the caller clears the selection and toasts. */
  onNotInPhase: () => void;
  /** Set while the record's heading is to take the focus once it shows; called when it has. */
  onHeadingFocused?: () => void;
}

export function ScreeningRecordPanel({
  row,
  config,
  phase,
  criteria,
  maximized,
  onDecided,
  onNotInPhase,
  onHeadingFocused,
}: ScreeningRecordPanelProps) {
  if (row === null) {
    return <Notice title={t('screening', 'panelPlaceholderTitle')} body={t('screening', 'panelPlaceholderBody')} />;
  }
  return (
    <AssignmentView
      key={row.assignment_id}
      assignmentId={row.assignment_id}
      row={row}
      config={config}
      phase={phase}
      criteria={criteria}
      maximized={maximized}
      onDecided={onDecided}
      onNotInPhase={onNotInPhase}
      onHeadingFocused={onHeadingFocused}
    />
  );
}
