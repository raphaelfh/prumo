/** The single primary next action of the Overview, rendered from the server's `label_key` and `href`. */
import {Link} from 'react-router';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

type NextAction = NonNullable<ProjectOverviewRead['next_action']>;

const LABEL = {
  import_references: 'actionImportReferences',
  plan_eligibility: 'actionPlanEligibility',
  set_up_screening: 'actionSetUpScreening',
  enroll_references: 'actionEnrollReferences',
  screen_title_abstract: 'actionScreenTitleAbstract',
  screen_full_text: 'actionScreenFullText',
  resolve_conflicts: 'actionResolveConflicts',
  send_to_full_text: 'actionSendToFullText',
  attach_missing_pdfs: 'actionAttachMissingPdfs',
  set_up_extraction: 'actionSetUpExtraction',
  open_included_reports: 'actionOpenIncluded',
} as const satisfies Record<NextAction['label_key'], string>;

export function OverviewNextAction({action}: {action: NextAction | null}) {
  return (
    <section aria-labelledby="overview-next-step" className="flex flex-col gap-2">
      <h3 id="overview-next-step" className="text-xs font-medium text-muted-foreground">
        {t('overview', 'nextStepTitle')}
      </h3>
      {action === null ? (
        <p className="text-[13px] text-foreground">{t('overview', 'nothingToDo')}</p>
      ) : (
        <Button asChild className="w-fit">
          <Link to={{search: action.href}}>{t('overview', LABEL[action.label_key])}</Link>
        </Button>
      )}
    </section>
  );
}
