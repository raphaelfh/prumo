import {render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/components/prisma/PrismaCountsPanel', () => ({
  PrismaCountsPanel: ({projectId}: {projectId: string}) => <div data-testid="prisma-panel" data-project-id={projectId} />,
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
});
