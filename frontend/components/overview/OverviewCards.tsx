/** The Overview's stage cards: one lead figure each, titled by a link to its section. */
import {ArrowRight} from 'lucide-react';
import type {ReactNode} from 'react';
import {Link} from 'react-router';

import {COARSE_HIT} from '@/components/ui/touch';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

import {Bar, count, Lead, Muted, OverviewPhaseGroups, State, YourWork} from './OverviewPhaseGroups';

type Phase = ProjectOverviewRead['screening']['title_abstract'];

/** `phase` is the screening phase the card shows: it says whether the caller has work there. */
function Card({
  title,
  search,
  phase,
  isChecking,
  children,
}: {
  title: string;
  search: string;
  phase?: Phase;
  /** Duplicates are looked for: nobody is asked to screen yet. */
  isChecking?: boolean;
  children: ReactNode;
}) {
  const personal = phase?.personal;
  const waiting = personal != null && ((personal.to_screen > 0 && !isChecking) || personal.conflicts_for_you > 0);
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2 rounded-lg border border-border p-4">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-foreground">
          <Link
            to={{search}}
            className={cn(
              'relative inline-flex items-center gap-1.5 rounded-sm hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
              COARSE_HIT,
            )}
          >
            {title}
            <ArrowRight aria-hidden className="h-4 w-4 text-muted-foreground" strokeWidth={1.5}/>
          </Link>
        </h3>
        {waiting && (
          <span className="shrink-0 rounded-md bg-warning/10 px-2 py-0.5 text-xs font-medium text-foreground">
            {t('overview', 'waitingOnYou')}
          </span>
        )}
      </div>
      {children}
    </section>
  );
}

function ProtocolLines({protocol}: {protocol: ProjectOverviewRead['protocol']}) {
  const {inclusion_criteria: criteria, needed_missing: missing, needed_total: total} = protocol;
  const facts = [
    ...(criteria + protocol.exclusion_reasons === 0
      ? [t('overview', protocol.question_written ? 'questionOnly' : 'noEligibility')]
      : [
          count('inclusionCriteria', criteria, 'inclusionCriteriaOne'),
          count('exclusionReasons', protocol.exclusion_reasons, 'exclusionReasonsOne'),
        ]),
    // The previous API sends no `to_register`: nothing is said about it.
    ...(protocol.to_register > 0 ? [count('toRegister', protocol.to_register)] : []),
  ];
  return (
    <>
      {missing === 0 ? (
        <State>{t('overview', 'neededComplete')}</State>
      ) : (
        <Lead>{count('fieldsLeft', missing, 'fieldsLeftOne')}</Lead>
      )}
      <Bar part={total - missing} whole={total}/>
      {missing > 0 && total > 0 && (
        <Muted>
          {t('overview', 'neededFilled')
            .replace('{{filled}}', String(total - missing))
            .replace('{{total}}', String(total))}
        </Muted>
      )}
      <Muted>{facts.join(' · ')}</Muted>
    </>
  );
}

/** `none` says that the stage has nothing set up: no form, no tool, or no tool that fits. */
function StageLines({stage, none}: {stage: ProjectOverviewRead['extraction']; none: 'noForm' | 'noTool' | 'noToolFits'}) {
  // The previous API sends no figures of what was selected outside prumo, nor of what lacks an answer.
  const {in_scope: included, published, incomplete = 0} = stage;
  const {external_in_scope: outside = 0, external_published: outsidePublished = 0} = stage;
  const articles =
    included === 0 ? t('overview', 'noIncludedReports') : count('includedReports', included, 'includedReportsOne');
  if (stage.active_templates === 0) {
    return (
      <>
        <State>{t('overview', none)}</State>
        <Muted>{articles}</Muted>
      </>
    );
  }
  const outsideLine = outside > 0 && (
    <Muted>
      {t('overview', 'publishedOutside').replace('{{published}}', String(outsidePublished)).replace('{{n}}', String(outside))}
    </Muted>
  );
  // Of both, so it comes after both.
  const incompleteLine = incomplete > 0 && <Muted>{count('incomplete', incomplete, 'incompleteOne')}</Muted>;
  if (included === 0) {
    return (
      <>
        <State>{articles}</State>
        {outsideLine}
        {incompleteLine}
      </>
    );
  }
  return (
    <>
      <Lead>
        {t('overview', 'publishedOfIncluded')
          .replace('{{published}}', String(published))
          .replace('{{included}}', String(included))}
      </Lead>
      <Bar part={published} whole={included}/>
      {outsideLine}
      {incompleteLine}
    </>
  );
}

/** The records to review, and the two figures of Reporting they come from. */
function ReferencesLines({references}: {references: ProjectOverviewRead['references']}) {
  const {identified, unique, removed_duplicates: removed, duplicate_groups: groups} = references;
  return (
    <>
      {/* The previous API sends only how many articles there are. */}
      <Lead>{count('referencesTotal', unique ?? references.total, 'referencesTotalOne')}</Lead>
      {identified !== undefined && removed > 0 && (
        <Muted>
          {count('referencesFound', removed, 'referencesFoundOne').replace('{{found}}', String(identified))}
        </Muted>
      )}
      {references.checking_duplicates ? (
        <Muted>{t('overview', 'checkingDuplicates')}</Muted>
      ) : groups ? (
        <Muted>{count('reasonDuplicates', groups, 'reasonDuplicatesOne')}</Muted>
      ) : null}
    </>
  );
}

/** Title and abstract. Before anyone chose who decides, a reviewer's records wait for them already. */
function ScreeningLines({screening}: {screening: ProjectOverviewRead['screening']}) {
  const {configured, title_abstract: phase} = screening;
  const phaseLabel = t('overview', 'phaseTitleAbstract');
  if (configured && phase) return <OverviewPhaseGroups phaseLabel={phaseLabel} phase={phase}/>;
  if (!phase?.personal) return <State>{t('overview', 'screeningOff')}</State>;
  return (
    <>
      <YourWork phaseLabel={phaseLabel} personal={phase.personal} team={phase.team}/>
      <Muted>{t('overview', 'screeningOff')}</Muted>
    </>
  );
}

export function OverviewCards({data}: {data: ProjectOverviewRead}) {
  const {protocol, references, screening, full_text: fullText} = data;
  const missingPdfs = fullText.missing_pdfs;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Card title={t('overview', 'cardProtocol')} search="?tab=protocol">
        <ProtocolLines protocol={protocol}/>
      </Card>
      <Card title={t('layout', 'navArticles')} search="?tab=articles">
        <ReferencesLines references={references}/>
      </Card>
      <Card
        title={t('overview', 'cardScreening')}
        search="?tab=screening&screeningTab=title_abstract"
        phase={screening.title_abstract}
        isChecking={references.checking_duplicates}
      >
        <ScreeningLines screening={screening}/>
      </Card>
      <Card
        title={t('overview', 'cardFullText')}
        search="?tab=screening&screeningTab=full_text"
        phase={screening.configured ? fullText.progress : null}
        isChecking={references.checking_duplicates}
      >
        {/* Before a choice the server sends the default, which has a full-text step: nobody has turned it on or off. */}
        {!screening.configured ? (
          <State>{t('overview', 'fullTextNotChosen')}</State>
        ) : fullText.progress === null ? (
          <State>{t('overview', 'fullTextOff')}</State>
        ) : (
          <OverviewPhaseGroups
            phaseLabel={t('overview', 'cardFullText')}
            phase={fullText.progress}
            note={
              missingPdfs === null
                ? undefined
                : missingPdfs > 0
                  ? count('missingPdfs', missingPdfs, 'missingPdfsOne')
                  : t('overview', 'noMissingPdfs')
            }
          />
        )}
      </Card>
      <Card title={t('overview', 'cardExtraction')} search="?tab=extraction">
        <StageLines none="noForm" stage={data.extraction}/>
      </Card>
      <Card title={t('overview', 'cardQuality')} search="?tab=quality">
        <StageLines none={data.quality_tool_fits === false ? 'noToolFits' : 'noTool'} stage={data.quality}/>
      </Card>
    </div>
  );
}
