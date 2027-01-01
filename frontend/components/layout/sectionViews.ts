import { t } from '@/lib/copy';
import { ARTICLES_VIEW_PARAM, viewOf } from '@/lib/protocol/view';
import { tabIdToLabel } from './sidebarConfig';

export interface SectionView {
  value: string;
  label: string;
  /** Stands for a label too long for the menu button of a narrow bar. */
  shortLabel?: string;
  urlParam: string;
  managerOnly?: boolean;
  /** The view shown when the URL names none (or an unknown one); else the first. */
  isDefault?: true;
}

const sectionViews: Record<string, SectionView[]> = {
  articles: [
    { value: 'articles', label: t('articles', 'viewArticles'), urlParam: ARTICLES_VIEW_PARAM, isDefault: true },
    { value: 'sources', label: t('articles', 'viewSources'), urlParam: ARTICLES_VIEW_PARAM },
  ],
  extraction: [
    { value: 'extraction', label: t('extraction', 'tabWorklist'), urlParam: 'extractionTab' },
    { value: 'dashboard', label: t('extraction', 'tabDashboard'), urlParam: 'extractionTab' },
    { value: 'analysis', label: t('extraction', 'tabAnalysis'), urlParam: 'extractionTab' },
    { value: 'configuration', label: t('extraction', 'tabConfiguration'), urlParam: 'extractionTab', managerOnly: true },
  ],
  quality: [
    { value: 'assessment', label: t('qa', 'tabAssessment'), urlParam: 'qaTab' },
    { value: 'dashboard', label: t('qa', 'tabDashboard'), urlParam: 'qaTab' },
    { value: 'summary', label: t('qa', 'tabSummary'), urlParam: 'qaTab' },
    { value: 'configuration', label: t('qa', 'tabConfiguration'), urlParam: 'qaTab', managerOnly: true },
  ],
  screening: [
    { value: 'duplicates', label: t('duplicates', 'tabDuplicates'), urlParam: 'screeningTab', managerOnly: true },
    {
      value: 'title_abstract',
      label: t('navigation', 'tabTitleAbstract'),
      shortLabel: t('navigation', 'tabTitleAbstractShort'),
      urlParam: 'screeningTab',
      isDefault: true,
    },
    { value: 'full_text', label: t('screening', 'tabFullText'), urlParam: 'screeningTab' },
    { value: 'second_look', label: t('navigation', 'tabSecondLook'), urlParam: 'screeningTab' },
  ],
  prisma: [
    { value: 'counts', label: t('reporting', 'tabCounts'), urlParam: 'reportingTab', isDefault: true },
    { value: 'diagram', label: t('reporting', 'tabDiagram'), urlParam: 'reportingTab' },
    { value: 'methods', label: t('reporting', 'tabMethods'), urlParam: 'reportingTab' },
    { value: 'search', label: t('reporting', 'tabSearch'), urlParam: 'reportingTab' },
    { value: 'audit', label: t('reporting', 'tabAudit'), urlParam: 'reportingTab', managerOnly: true },
  ],
};

export function defaultSectionView(views: SectionView[]): SectionView {
  return views.find((v) => v.isDefault) ?? views[0];
}

/** The view the URL names; the default when it names none or an unknown one. `views` is not empty. */
export function viewFromUrl(views: SectionView[], params: URLSearchParams): SectionView {
  return views.find((v) => v.value === params.get(v.urlParam)) ?? defaultSectionView(views);
}

/** The name of a section. Search is a view of the protocol, and an entry of the sidebar by that name. */
export function sectionTitle(sectionId: string, params: URLSearchParams): string {
  return sectionId === 'protocol' && viewOf(params) === 'search' ? t('protocol', 'sectionSearch') : tabIdToLabel[sectionId];
}

export function getSectionViews(sectionId: string): SectionView[] {
  return sectionViews[sectionId] ?? [];
}

/**
 * Tabs too wide for the bar's usual fold: Screening's, with a count on each and Setup
 * beside them. For every role, so that a role read that arrives late moves nothing.
 */
export function hasWideViews(sectionId: string): boolean {
  return sectionId === 'screening';
}

export const sectionDescriptionKey: Record<
  string,
  'sectionDescriptionExtraction' | 'sectionDescriptionQuality' | 'sectionDescriptionReporting'
> = {
  extraction: 'sectionDescriptionExtraction',
  quality: 'sectionDescriptionQuality',
  prisma: 'sectionDescriptionReporting',
};
