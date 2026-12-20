/**
 * ProjectProvider must accept every section the sidebar can link to. It once
 * kept its own tab list, which lacked `protocol`, so the Protocol entry and
 * the Screening "edit in Protocol" link both fell back to Articles.
 */
import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {MemoryRouter, useLocation} from 'react-router';
import {ProjectProvider, useProject} from '@/contexts/ProjectContext';
import {sidebarItems} from '@/components/layout/sidebarConfig';

function Probe() {
  const {activeTab} = useProject();
  const location = useLocation();
  return (
    <>
      <span data-testid="tab">{activeTab}</span>
      <span data-testid="search">{location.search}</span>
    </>
  );
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <ProjectProvider>
        <Probe />
      </ProjectProvider>
    </MemoryRouter>,
  );
}

describe('ProjectProvider tab routing', () => {
  it.each(sidebarItems.map((item) => item.id))('keeps ?tab=%s active', (id) => {
    renderAt(`/projects/p1?tab=${id}`);
    expect(screen.getByTestId('tab')).toHaveTextContent(id);
  });

  it('preserves the section param on a Protocol deep link', () => {
    renderAt('/projects/p1?tab=protocol&section=eligibility');
    expect(screen.getByTestId('tab')).toHaveTextContent('protocol');
    expect(screen.getByTestId('search')).toHaveTextContent('tab=protocol');
    expect(screen.getByTestId('search')).toHaveTextContent('section=eligibility');
  });

  it('falls back to articles for an unknown tab', () => {
    renderAt('/projects/p1?tab=bogus');
    expect(screen.getByTestId('tab')).toHaveTextContent('articles');
  });
});
