import {render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/components/prisma/PrismaCountsPanel', () => ({
  PrismaCountsPanel: ({projectId}: {projectId: string}) => <div data-testid="prisma-panel" data-project-id={projectId} />,
}));

vi.mock('@/components/reporting/PrismaDiagramView', () => ({
  PrismaDiagramView: ({projectId}: {projectId: string}) => <div data-testid="diagram-view" data-project-id={projectId} />,
}));

vi.mock('@/components/reporting/AuditGate', () => ({
  AuditGate: ({projectId}: {projectId: string}) => <div data-testid="audit-gate" data-project-id={projectId} />,
}));

vi.mock('@/components/reporting/MethodsView', () => ({
  MethodsView: ({projectId}: {projectId: string}) => <div data-testid="methods-view" data-project-id={projectId} />,
}));

vi.mock('@/components/reporting/SearchReportView', () => ({
  SearchReportView: ({projectId}: {projectId: string}) => <div data-testid="search-report" data-project-id={projectId} />,
}));

import {ReportingTab} from '@/components/reporting/ReportingTab';

function renderAt(search: string) {
  return render(
    <MemoryRouter initialEntries={[`/projects/p1${search}`]}>
      <ReportingTab projectId="p1" />
    </MemoryRouter>,
  );
}

describe('ReportingTab', () => {
  it('shows the counts panel by default', () => {
    renderAt('?tab=prisma');
    expect(screen.getByTestId('prisma-panel')).toHaveAttribute('data-project-id', 'p1');
  });

  it('falls back to counts for an unknown reportingTab', () => {
    renderAt('?tab=prisma&reportingTab=nope');
    expect(screen.getByTestId('prisma-panel')).toBeInTheDocument();
  });

  it('shows the diagram for ?reportingTab=diagram', () => {
    renderAt('?tab=prisma&reportingTab=diagram');
    expect(screen.getByTestId('diagram-view')).toHaveAttribute('data-project-id', 'p1');
    expect(screen.queryByTestId('prisma-panel')).toBeNull();
  });

  it('shows the audit gate for ?reportingTab=audit', () => {
    renderAt('?tab=prisma&reportingTab=audit');
    expect(screen.getByTestId('audit-gate')).toHaveAttribute('data-project-id', 'p1');
    expect(screen.queryByTestId('prisma-panel')).toBeNull();
  });

  it('shows the methods view for ?reportingTab=methods', () => {
    renderAt('?tab=prisma&reportingTab=methods');
    expect(screen.getByTestId('methods-view')).toHaveAttribute('data-project-id', 'p1');
  });

  it('shows the search report for ?reportingTab=search', () => {
    renderAt('?tab=prisma&reportingTab=search');
    expect(screen.getByTestId('search-report')).toHaveAttribute('data-project-id', 'p1');
    expect(screen.queryByTestId('prisma-panel')).toBeNull();
  });
});
