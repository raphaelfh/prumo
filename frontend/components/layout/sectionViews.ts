import { t } from '@/lib/copy';

export interface SectionView {
  value: string;
  label: string;
  urlParam: string;
  managerOnly?: boolean;
  /** The view shown when the URL names none (or an unknown one); else the first. */
  isDefault?: true;
}

const sectionViews: Record<string, SectionView[]> = {
  protocol: [
    { value: 'document', label: t('protocolBoard', 'viewDocument'), urlParam: 'protocolTab', isDefault: true },
    { value: 'board', label: t('protocolBoard', 'viewBoard'), urlParam: 'protocolTab' },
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
    { value: 'title_abstract', label: t('screening', 'tabTitleAbstract'), urlParam: 'screeningTab', isDefault: true },
    { value: 'full_text', label: t('screening', 'tabFullText'), urlParam: 'screeningTab' },
    { value: 'calibration', label: t('screeningAi', 'tabCalibration'), urlParam: 'screeningTab', managerOnly: true },
    { value: 'settings', label: t('screening', 'tabSettings'), urlParam: 'screeningTab', managerOnly: true },
  ],
  prisma: [
    { value: 'counts', label: t('reporting', 'tabCounts'), urlParam: 'reportingTab', isDefault: true },
    { value: 'diagram', label: t('reporting', 'tabDiagram'), urlParam: 'reportingTab' },
    { value: 'methods', label: t('reporting', 'tabMethods'), urlParam: 'reportingTab' },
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

export function getSectionViews(sectionId: string): SectionView[] {
  return sectionViews[sectionId] ?? [];
}

export const sectionDescriptionKey: Record<
  string,
  'sectionDescriptionExtraction' | 'sectionDescriptionQuality' | 'sectionDescriptionReporting'
> = {
  extraction: 'sectionDescriptionExtraction',
  quality: 'sectionDescriptionQuality',
  prisma: 'sectionDescriptionReporting',
};
