/** From a project to a settings page and back, through the top bar. */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {Link, MemoryRouter, Route, Routes, useLocation} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/components/user/ProfileSection', () => ({ProfileSection: () => <div>profile section</div>}));
vi.mock('@/components/user/SecuritySection', () => ({SecuritySection: () => <div>security section</div>}));
vi.mock('@/components/user/AboutSection', () => ({AboutSection: () => <div>about section</div>}));
vi.mock('@/components/user/IntegrationsSection', () => ({IntegrationsSection: () => <Integrations />}));

import {HeaderActionsProvider, useHeaderBack} from '@/contexts/HeaderActionsContext';
import {useReturnState, useWayBack} from '@/hooks/useWayBack';
import UserSettings from '@/pages/UserSettings';

function Integrations() {
  return <p>{`from ${useWayBack()?.projectId ?? 'nowhere'}`}</p>;
}

function TopBar() {
  const back = useHeaderBack();
  const {pathname, search} = useLocation();
  return (
    <>
      <output data-testid="url">{pathname + search}</output>
      {back && <button onClick={back.onBack}>{back.label}</button>}
    </>
  );
}

function Work() {
  const state = useReturnState();
  return (
    <>
      <Link to="/settings?tab=integrations" state={state}>
        Add a key
      </Link>
      <Link to="/projects/p1?tab=settings&section=ai-engine" state={state}>
        For the project
      </Link>
    </>
  );
}

const mount = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <HeaderActionsProvider>
        <TopBar />
        <Routes>
          <Route path="/settings" element={<UserSettings />} />
          <Route path="*" element={<Work />} />
        </Routes>
      </HeaderActionsProvider>
    </MemoryRouter>,
  );

const RUN = '/projects/p1/extraction/a1?section=methods';
const back = () => screen.queryByRole('button', {name: 'Back to your project'});

describe('the way back from settings', () => {
  it('leads to the exact address the person left', async () => {
    mount(RUN);
    expect(back()).toBeNull();
    await userEvent.click(screen.getByRole('link', {name: 'Add a key'}));
    expect(screen.getByText('from p1')).toBeInTheDocument();
    await userEvent.click(back()!);
    expect(screen.getByTestId('url')).toHaveTextContent(RUN);
    expect(back()).toBeNull();
  });

  it('stays while the person looks at another settings tab', async () => {
    mount(RUN);
    await userEvent.click(screen.getByRole('link', {name: 'Add a key'}));
    await userEvent.click(screen.getByRole('tab', {name: 'Security'}));
    expect(screen.getByText('security section')).toBeInTheDocument();
    await userEvent.click(back()!);
    expect(screen.getByTestId('url')).toHaveTextContent(RUN);
  });

  it('through a second settings page, it is still the first place', async () => {
    mount(RUN);
    await userEvent.click(screen.getByRole('link', {name: 'For the project'}));
    await userEvent.click(screen.getByRole('link', {name: 'Add a key'}));
    await userEvent.click(back()!);
    expect(screen.getByTestId('url')).toHaveTextContent(RUN);
  });

  it('is not offered to somebody who opened settings by themselves', () => {
    mount('/settings?tab=integrations');
    expect(screen.getByText('from nowhere')).toBeInTheDocument();
    expect(back()).toBeNull();
  });
});
