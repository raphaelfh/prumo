/**
 * ProjectProvider reports the section the URL names and nothing else: no
 * state, no setter, no URL write. It once kept its own tab list (which lacked
 * `protocol`) and a mount effect that wrote `?tab=` back, so a bare project
 * URL was rewritten and redirecting children were clobbered.
 */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';
import {MemoryRouter, useLocation, useNavigate} from 'react-router';
import {ProjectProvider, useProject} from '@/contexts/ProjectContext';
import {sidebarItems} from '@/components/layout/sidebarConfig';

function Probe() {
  const context = useProject();
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <>
      <span data-testid="tab">{context.activeTab}</span>
      <span data-testid="search">{location.search}</span>
      <span data-testid="keys">{Object.keys(context).sort().join(',')}</span>
      <button type="button" onClick={() => navigate('/projects/p1?tab=quality')}>go-quality</button>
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
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=protocol&section=eligibility');
  });

  it('bare project route is the Overview and the URL is not rewritten', () => {
    renderAt('/projects/p1');
    expect(screen.getByTestId('tab')).toHaveTextContent('overview');
    expect(screen.getByTestId('search')).toHaveTextContent(/^$/);
  });

  it('falls back to the Overview for an unknown tab without rewriting the URL', () => {
    renderAt('/projects/p1?tab=bogus');
    expect(screen.getByTestId('tab')).toHaveTextContent('overview');
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=bogus');
  });

  it('exposes no tab setter', () => {
    renderAt('/projects/p1?tab=articles');
    expect(screen.getByTestId('keys')).toHaveTextContent('activeTab,project,setProject');
  });

  it('follows a URL change without writing to it', async () => {
    renderAt('/projects/p1?tab=articles');
    await userEvent.click(screen.getByRole('button', {name: 'go-quality'}));
    expect(screen.getByTestId('tab')).toHaveTextContent('quality');
    expect(screen.getByTestId('search')).toHaveTextContent('?tab=quality');
  });
});
