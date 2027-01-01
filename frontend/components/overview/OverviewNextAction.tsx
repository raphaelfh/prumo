/**
 * The single primary next action of the Overview. The server chooses it and sends its link and the
 * figure it is about: nothing is counted here.
 */
import {Link} from 'react-router';

import {EligibilityLink} from '@/components/protocol/EligibilityLink';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

import {count, type OverviewKey} from './OverviewPhaseGroups';

type NextAction = NonNullable<ProjectOverviewRead['next_action']>;

interface ActionCopy {
  label: OverviewKey;
  /** Why this action; with `{{n}}` it is said only when the server sent the figure. */
  reason: OverviewKey;
  reasonOne?: OverviewKey;
  /** Muted, under the reason: the stage it belongs to, or what to know before it. "Next step" without one. */
  line?: OverviewKey;
}

const ACTIONS: Record<NextAction['label_key'], ActionCopy> = {
  import_references: {label: 'actionImportReferences', reason: 'newProjectTitle'},
  plan_eligibility: {label: 'actionPlanEligibility', reason: 'noEligibility'},
  compare_duplicates: {
    label: 'actionCompareDuplicates',
    reason: 'reasonDuplicates',
    reasonOne: 'reasonDuplicatesOne',
    line: 'lineDuplicates',
  },
  set_up_screening: {label: 'actionSetUpScreening', reason: 'reasonScreeningOff'},
  screen_title_abstract: {
    label: 'actionScreenTitleAbstract',
    reason: 'reasonRecords',
    reasonOne: 'reasonRecordsOne',
    line: 'phaseTitleAbstract',
  },
  screen_full_text: {
    label: 'actionScreenFullText',
    reason: 'reasonFullTexts',
    reasonOne: 'reasonFullTextsOne',
    line: 'cardFullText',
  },
  resolve_conflicts: {
    label: 'actionResolveConflicts',
    reason: 'reasonConflicts',
    reasonOne: 'reasonConflictsOne',
    line: 'cardScreening',
  },
  attach_missing_pdfs: {
    label: 'actionAttachMissingPdfs',
    reason: 'missingPdfs',
    reasonOne: 'missingPdfsOne',
    line: 'lineMissingPdfs',
  },
  set_up_extraction: {
    label: 'actionSetUpExtraction',
    reason: 'includedReports',
    reasonOne: 'includedReportsOne',
    line: 'lineSetUpExtraction',
  },
  publish_form: {label: 'actionPublishForm', reason: 'reasonFormNotPublished', line: 'linePublishForm'},
  extract_reports: {
    label: 'actionOpenExtraction',
    reason: 'reasonToExtract',
    reasonOne: 'reasonToExtractOne',
    line: 'lineToAnswer',
  },
  publish_extraction: {
    label: 'actionOpenExtraction',
    reason: 'reasonToPublish',
    reasonOne: 'reasonToPublishOne',
    line: 'lineToPublish',
  },
  choose_quality_tool: {label: 'actionChooseQualityTool', reason: 'reasonNoQualityTool', line: 'lineNoQualityTool'},
  assess_reports: {
    label: 'actionOpenQuality',
    reason: 'reasonToAssess',
    reasonOne: 'reasonToAssessOne',
    line: 'lineToAnswer',
  },
  publish_quality: {
    label: 'actionOpenQuality',
    reason: 'reasonToPublishQuality',
    reasonOne: 'reasonToPublishQualityOne',
    line: 'lineToPublish',
  },
  open_reporting: {label: 'actionOpenReporting', reason: 'reasonAllPublished', line: 'lineAllPublished'},
};

/** Records or included articles that somebody else, and not the caller, still has to answer or publish. */
function waitsForOthers({screening, full_text: fullText, extraction, quality}: ProjectOverviewRead): boolean {
  return (
    [screening.title_abstract, fullText.progress].some((phase) => phase && phase.team.decided < phase.team.enrolled) ||
    [extraction, quality].some((stage) => stage.active_templates > 0 && stage.published < stage.in_scope)
  );
}

export function OverviewNextAction({data}: {data: ProjectOverviewRead}) {
  const action = data.next_action;
  const title = t('overview', 'nextStepTitle');
  if (action === null) {
    return (
      <section aria-label={title}>
        <p className="text-[13px] text-foreground">
          {t('overview', waitsForOthers(data) ? 'waitingForOthers' : 'nothingToDo')}
        </p>
      </section>
    );
  }
  // Another version of the server can name a step this one does not know: its link is enough.
  const known = ACTIONS[action.label_key] as ActionCopy | undefined;
  const isCounted = known !== undefined && t('overview', known.reason).includes('{{n}}');
  // An older API sends no figure: then only "Next step" is known.
  const said = known && (!isCounted || action.count) ? count(known.reason, action.count ?? 0, known.reasonOne) : null;
  const label = t('overview', known?.label ?? 'actionUnknown');
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-3 rounded-lg bg-info/10 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <h3 className="text-base font-semibold text-foreground">{said ?? title}</h3>
        {said !== null && <p className="text-[13px] text-muted-foreground">{known?.line ? t('overview', known.line) : title}</p>}
      </div>
      <Button asChild className="w-fit shrink-0">
        {action.label_key === 'plan_eligibility' ? (
          <EligibilityLink>{label}</EligibilityLink>
        ) : (
          <Link to={{search: action.href}}>{label}</Link>
        )}
      </Button>
    </section>
  );
}
