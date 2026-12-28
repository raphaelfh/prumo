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

/**
 * Why this action: the reason, then the muted line under it (its phase, or "Next step").
 * Without the figure it counts (null or 0) there is no reason to give, only "Next step".
 */
function reasonOf(data: ProjectOverviewRead, key: NextAction['label_key']): [string, string?] {
  const titleAbstract = data.screening.title_abstract?.personal;
  const fullText = data.full_text.progress?.personal;
  const next = t('overview', 'nextStepTitle');
  const taPhase = t('overview', 'phaseTitleAbstract');
  const ftPhase = t('overview', 'cardFullText');
  const counted = (
    n: number | null | undefined,
    many: Parameters<typeof count>[0],
    one: Parameters<typeof count>[0],
    line: string,
  ): [string, string?] => (n ? [count(many, n, one), line] : [next]);
  switch (key) {
    case 'resolve_conflicts': {
      // The server opens full text first, so that phase alone is counted when it has any.
      const inFullText = (fullText?.conflicts_for_you ?? 0) > 0;
      const conflicts = (inFullText ? fullText : titleAbstract)?.conflicts_for_you;
      return counted(conflicts, 'reasonConflicts', 'reasonConflictsOne', inFullText ? ftPhase : taPhase);
    }
    case 'screen_title_abstract':
      return counted(titleAbstract?.to_screen, 'reasonRecords', 'reasonRecordsOne', taPhase);
    case 'screen_full_text':
      return counted(fullText?.to_screen, 'reasonFullTexts', 'reasonFullTextsOne', ftPhase);
    case 'attach_missing_pdfs':
      return counted(data.full_text.missing_pdfs, 'reasonNoPdf', 'reasonNoPdfOne', ftPhase);
    case 'plan_eligibility':
      return [t('overview', 'noEligibility'), next];
    case 'set_up_screening':
      return [t('overview', 'reasonScreeningOff'), next];
    case 'set_up_extraction':
    case 'open_included_reports':
      return counted(data.extraction.in_scope, 'includedReports', 'includedReportsOne', next);
    case 'import_references':
      return [t('overview', 'newProjectTitle'), next];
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
  const [reason, line] = reasonOf(data, action.label_key);
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-3 rounded-lg bg-info/10 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <h3 className="text-base font-semibold text-foreground">{reason}</h3>
        {line !== undefined && <p className="text-[13px] text-muted-foreground">{line}</p>}
      </div>
      <Button asChild className="w-fit shrink-0">
        <Link to={{search: action.href}}>{t('overview', LABEL[action.label_key])}</Link>
      </Button>
    </section>
  );
}
