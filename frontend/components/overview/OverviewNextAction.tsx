/**
 * The single primary next action of the Overview. The server chooses it and sends its link and the
 * figure it is about: nothing is counted here.
 */
import {Loader2} from 'lucide-react';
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
  /** Another way on, beside the one action. */
  other?: {label: OverviewKey; search: string};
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

/** What to say of an action and the figure in it: Reporting says first what the quality step leaves open. */
function copyOf(
  action: NextAction,
  {quality, quality_tool_fits: toolFits, can_manage: canManage}: ProjectOverviewRead,
): {copy: ActionCopy | undefined; n: number | null | undefined} {
  // Another version of the server can name a step this one does not know: its link is enough.
  const copy = ACTIONS[action.label_key] as ActionCopy | undefined;
  const incomplete = quality.incomplete ?? 0;
  // Screening did not include these.
  if (action.outside && copy === ACTIONS.set_up_extraction) {
    return {copy: {...copy, reason: 'reasonToExtract', reasonOne: 'reasonToExtractOne'}, n: action.count};
  }
  if (copy !== ACTIONS.open_reporting) return {copy, n: action.count};
  if (quality.active_templates === 0 && toolFits === false) {
    return {
      copy: {
        ...copy,
        reason: 'reasonExtractionPublished',
        line: 'lineNoToolFits',
        other: canManage ? {label: 'actionSeeQualityTools', search: '?tab=quality'} : undefined,
      },
      n: null,
    };
  }
  if (incomplete === 0) return {copy, n: null};
  // The count holds the reports selected outside prumo too, which the included list leaves out.
  const scope = (quality.external_published ?? 0) > 0 ? 'all' : 'included';
  return {
    copy: {
      ...copy,
      reason: 'reasonIncomplete',
      reasonOne: 'reasonIncompleteOne',
      line: 'lineIncomplete',
      other: {label: 'actionOpenQuality', search: `?tab=quality&scope=${scope}`},
    },
    n: incomplete,
  };
}

/** Records or articles of the review, those selected outside prumo too, that somebody else, and not the caller, still has to answer or publish. */
function waitsForOthers({screening, full_text: fullText, extraction, quality}: ProjectOverviewRead): boolean {
  return (
    [screening.title_abstract, fullText.progress].some((phase) => phase && phase.team.decided < phase.team.enrolled) ||
    [extraction, quality].some(
      (stage) =>
        stage.active_templates > 0 &&
        stage.published + (stage.external_published ?? 0) < stage.in_scope + (stage.external_in_scope ?? 0),
    )
  );
}

export function OverviewNextAction({data}: {data: ProjectOverviewRead}) {
  const action = data.next_action;
  const title = t('overview', 'nextStepTitle');
  if (action === null && data.references.checking_duplicates) {
    return (
      <section aria-label={title} className="flex items-start gap-3 rounded-lg bg-info/10 p-4">
        <Loader2 aria-hidden className="mt-1 h-4 w-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" strokeWidth={1.5}/>
        <div role="status" className="min-w-0">
          <h3 className="text-base font-semibold text-foreground">{t('overview', 'checkingDuplicates')}</h3>
          <p className="text-[13px] text-muted-foreground">{t('overview', 'checkingDuplicatesLine')}</p>
        </div>
      </section>
    );
  }
  if (action === null) {
    return (
      <section aria-label={title}>
        <p className="text-[13px] text-foreground">
          {t('overview', waitsForOthers(data) ? 'waitingForOthers' : 'nothingToDo')}
        </p>
      </section>
    );
  }
  const {copy: known, n} = copyOf(action, data);
  const isCounted = known !== undefined && t('overview', known.reason).includes('{{n}}');
  // An older API sends no figure: then only "Next step" is known.
  const said = known && (!isCounted || n) ? count(known.reason, n ?? 0, known.reasonOne) : null;
  const line = known?.line ? t('overview', known.line) : title;
  const label = t('overview', known?.label ?? 'actionUnknown');
  return (
    <section
      aria-label={title}
      className="flex flex-col gap-3 rounded-lg bg-info/10 p-4 sm:flex-row sm:items-center sm:justify-between"
    >
      <div className="min-w-0">
        <h3 className="text-base font-semibold text-foreground">{said ?? title}</h3>
        {said !== null && (
          <p className="text-[13px] text-muted-foreground">
            {action.outside ? `${t('overview', 'lineOutside')} ${line}` : line}
          </p>
        )}
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        {known?.other && (
          <Button asChild variant="outline">
            <Link to={{search: known.other.search}}>{t('overview', known.other.label)}</Link>
          </Button>
        )}
        <Button asChild>
          {action.label_key === 'plan_eligibility' ? (
            <EligibilityLink>{label}</EligibilityLink>
          ) : (
            <Link to={{search: action.href}}>{label}</Link>
          )}
        </Button>
      </div>
    </section>
  );
}
