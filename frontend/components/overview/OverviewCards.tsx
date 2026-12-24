/** The Overview's stage cards: read-only summaries; the single next action lives above them. */
import type {ReactNode} from 'react';

import {t} from '@/lib/copy';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

import {count, OverviewPhaseGroups} from './OverviewPhaseGroups';

function Card({title, children}: {title: string; children: ReactNode}) {
  return (
    <section aria-label={title} className="flex flex-col gap-1.5 rounded-lg border border-border/40 p-4">
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

const Line = ({children}: {children: ReactNode}) => <p className="text-[13px] text-foreground">{children}</p>;

function StageLines({stage}: {stage: ProjectOverviewRead['extraction']}) {
  return (
    <>
      <Line>
        {stage.in_scope === 0 ? t('overview', 'noIncludedReports') : count('includedReports', stage.in_scope, 'includedReportsOne')}
      </Line>
      <Line>
        {stage.active_templates === 0 ? t('overview', 'noTemplate') : count('publishedReports', stage.published)}
      </Line>
    </>
  );
}

export function OverviewCards({data}: {data: ProjectOverviewRead}) {
  const {protocol, references, screening, full_text: fullText} = data;
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Card title={t('overview', 'cardProtocol')}>
        {protocol.inclusion_criteria === 0 ? (
          <Line>{t('overview', 'noEligibility')}</Line>
        ) : (
          <>
            <Line>{count('inclusionCriteria', protocol.inclusion_criteria, 'inclusionCriteriaOne')}</Line>
            <Line>{count('exclusionReasons', protocol.exclusion_reasons, 'exclusionReasonsOne')}</Line>
          </>
        )}
        <Line>
          {protocol.needed_missing === 0
            ? t('overview', 'neededComplete')
            : t('overview', 'neededMissing')
                .replace('{{missing}}', String(protocol.needed_missing))
                .replace('{{total}}', String(protocol.needed_total))}
        </Line>
        {/* The previous API sends no `to_register`: no line, and the one above shows its numbers. */}
        {protocol.to_register > 0 && <Line>{t('overview', 'toRegister').replace('{{n}}', String(protocol.to_register))}</Line>}
      </Card>
      <Card title={t('overview', 'cardReferences')}>
        <Line>{count('referencesTotal', references.total, 'referencesTotalOne')}</Line>
        <Line>{count('referencesRemoved', references.removed_duplicates)}</Line>
      </Card>
      <Card title={t('overview', 'cardScreening')}>
        {screening.title_abstract === null ? (
          <Line>{t('overview', 'screeningOff')}</Line>
        ) : (
          <>
            <OverviewPhaseGroups phaseLabel={t('overview', 'phaseTitleAbstract')} phase={screening.title_abstract}/>
            {screening.not_enrolled > 0 && <Line>{count('notEnrolled', screening.not_enrolled, 'notEnrolledOne')}</Line>}
          </>
        )}
      </Card>
      <Card title={t('overview', 'cardFullText')}>
        {fullText.progress === null ? (
          <Line>{t('overview', 'fullTextOff')}</Line>
        ) : (
          <>
            <OverviewPhaseGroups phaseLabel={t('overview', 'cardFullText')} phase={fullText.progress}/>
            {fullText.awaiting_send > 0 && <Line>{count('awaitingFullText', fullText.awaiting_send, 'awaitingFullTextOne')}</Line>}
            {fullText.missing_pdfs !== null && (
              <Line>
                {fullText.missing_pdfs > 0 ? count('missingPdfs', fullText.missing_pdfs, 'missingPdfsOne') : t('overview', 'noMissingPdfs')}
              </Line>
            )}
          </>
        )}
      </Card>
      <Card title={t('overview', 'cardExtraction')}>
        <StageLines stage={data.extraction}/>
      </Card>
      <Card title={t('overview', 'cardQuality')}>
        <StageLines stage={data.quality}/>
      </Card>
    </div>
  );
}
