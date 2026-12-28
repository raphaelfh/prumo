/**
 * The single primary next action of the Overview: the server's `label_key` and `href`, under
 * the reason for it, read from figures of the same response.
 */
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

import {count} from './OverviewPhaseGroups';

type NextAction = NonNullable<ProjectOverviewRead['next_action']>;

const LABEL = {
  import_references: 'actionImportReferences',
  plan_eligibility: 'actionPlanEligibility',
  set_up_screening: 'actionSetUpScreening',
  screen_title_abstract: 'actionScreenTitleAbstract',
  screen_full_text: 'actionScreenFullText',
  resolve_conflicts: 'actionResolveConflicts',
  attach_missing_pdfs: 'actionAttachMissingPdfs',
  set_up_extraction: 'actionSetUpExtraction',
  open_included_reports: 'actionOpenIncluded',
} as const satisfies Record<NextAction['label_key'], string>;

/** Why this action, and the phase it belongs to when it has one. */
function reasonOf(data: ProjectOverviewRead, key: NextAction['label_key']): [string, string?] {
  const titleAbstract = data.screening.title_abstract?.personal;
  const fullText = data.full_text.progress?.personal;
  const taPhase = t('overview', 'phaseTitleAbstract');
  const ftPhase = t('overview', 'cardFullText');
  switch (key) {
    case 'resolve_conflicts': {
      // The server opens full text first, so that phase alone is counted when it has any.
      const inFullText = (fullText?.conflicts_for_you ?? 0) > 0;
      const n = (inFullText ? fullText : titleAbstract)?.conflicts_for_you ?? 0;
      return [count('reasonConflicts', n, 'reasonConflictsOne'), inFullText ? ftPhase : taPhase];
    }
    case 'screen_title_abstract':
      return [count('reasonRecords', titleAbstract?.to_screen ?? 0, 'reasonRecordsOne'), taPhase];
    case 'screen_full_text':
      return [count('reasonFullTexts', fullText?.to_screen ?? 0, 'reasonFullTextsOne'), ftPhase];
    case 'attach_missing_pdfs':
      return [count('reasonNoPdf', data.full_text.missing_pdfs ?? 0, 'reasonNoPdfOne'), ftPhase];
    case 'plan_eligibility':
      return [t('overview', 'noEligibility')];
    case 'set_up_screening':
      return [t('overview', 'reasonScreeningOff')];
    case 'set_up_extraction':
    case 'open_included_reports':
      return [count('includedReports', data.extraction.in_scope, 'includedReportsOne')];
    case 'import_references':
      return [t('overview', 'newProjectTitle')];
  }
}

export function OverviewNextAction({data}: {data: ProjectOverviewRead}) {
  const action = data.next_action;
  const title = t('overview', 'nextStepTitle');
  if (action === null) {
    return (
      <section aria-label={title}>
        <p className="text-[13px] text-foreground">{t('overview', 'nothingToDo')}</p>
      </section>
    );
  }
  const [reason, phase] = reasonOf(data, action.label_key);
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-3 rounded-lg bg-info/10 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <p className="text-base font-semibold text-foreground">{reason}</p>
        <p className="text-[13px] text-muted-foreground">{phase ?? title}</p>
      </div>
      <Button asChild className="w-fit shrink-0">
        <Link to={{search: action.href}}>{t('overview', LABEL[action.label_key])}</Link>
      </Button>
    </section>
  );
}
