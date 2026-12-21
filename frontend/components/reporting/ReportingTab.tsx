/**
 * The project's Reporting tab (the `prisma` section, relabelled; decision 12).
 * The subview comes from the section registry and syncs to `?reportingTab=`:
 * Counts is the default, and an unknown value shows it too, so `?tab=prisma`
 * links keep working.
 */
import type {ComponentType} from 'react';
import {useSearchParams} from 'react-router';

import {defaultSectionView, getSectionViews} from '@/components/layout/sectionViews';
import {AuditGate} from '@/components/reporting/AuditGate';
import {MethodsView} from '@/components/reporting/MethodsView';
import {PrismaDiagramView} from '@/components/reporting/PrismaDiagramView';
import {PrismaCountsPanel} from '@/components/prisma/PrismaCountsPanel';

const VIEWS: Record<string, ComponentType<{projectId: string}>> = {
  counts: PrismaCountsPanel,
  diagram: PrismaDiagramView,
  methods: MethodsView,
  audit: AuditGate,
};

export function ReportingTab({projectId}: {projectId: string}) {
  const [searchParams] = useSearchParams();
  const views = getSectionViews('prisma');
  const requested = searchParams.get(views[0].urlParam);
  const active = views.find((v) => v.value === requested) ?? defaultSectionView(views);
  const View = VIEWS[active.value];
  return <View projectId={projectId} />;
}
