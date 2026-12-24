/** The note of what the Protocol page does on arrival: it lasts through the landing and no further. */
import {act, render, screen, waitFor} from '@testing-library/react';
import {lazy, Suspense, useEffect} from 'react';
import {BrowserRouter, Route, Routes, useNavigate, type NavigateFunction} from 'react-router';
import {beforeEach, describe, expect, it} from 'vitest';

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {clearAllStartText, keepStartText, setArrival, startTextOf, takeArrival} from '@/stores/protocolStartText';

const TEXT = 'Do statins help?';
const LANDING = '/projects/new?tab=protocol';

let navigate: NavigateFunction;
function Navigator() {
  const go = useNavigate();
  useEffect(() => {
    navigate = go;
  });
  return null;
}

/** The app's shape: the guard above the routes, and a project page whose code loads when the test says. */
function mount() {
  let release = () => {};
  const loading = new Promise<{default: () => React.JSX.Element}>((resolve) => {
    release = () => resolve({default: () => <p>project page</p>});
  });
  const Page = lazy(() => loading);
  render(
    <BrowserRouter>
      <Suspense fallback={<p>loading</p>}>
        <Navigator />
        <LeaveGuardDialog />
        <Routes>
          <Route path="/" element={<p>hub</p>} />
          <Route path="/settings" element={<p>settings page</p>} />
          <Route path="/projects/:projectId/*" element={<Page />} />
        </Routes>
      </Suspense>
    </BrowserRouter>,
  );
  return {release: () => act(async () => release())};
}

const go = (to: string) => act(async () => void (await navigate(to)));
const land = () =>
  act(async () => {
    void navigate(LANDING);
    keepStartText('new', TEXT);
    setArrival('new', 'draft');
  });

beforeEach(() => {
  clearAllStartText();
  window.history.replaceState(null, '', '/');
});

describe('the arrival note', () => {
  it('waits through the landing: while the code of the page loads, once it shows, and in its sections', async () => {
    const page = mount();
    await land();
    // Still the old page: its code is on the way.
    expect(screen.getByText('hub')).toBeInTheDocument();
    await page.release();
    expect(await screen.findByText('project page')).toBeInTheDocument();
    await go('/projects/new?tab=protocol&section=methods');
    expect(takeArrival('new', 'draft')).toBe(true);
  });

  it.each(['/projects/new?tab=articles', '/projects/p2?tab=protocol', '/projects/new/extraction/a1', '/settings', '/'])(
    'after the landing, going to %s forgets it; the text stays',
    async (to) => {
      const page = mount();
      await land();
      await page.release();
      await screen.findByText('project page');
      await go(to);
      expect(takeArrival('new', 'draft')).toBe(false);
      expect(startTextOf('new')).toBe(TEXT);
    },
  );

  it.each(['a link', 'Back'])('left by %s while the code still loads: forgotten', async (how) => {
    const page = mount();
    await land();
    if (how === 'a link') {
      await go('/settings');
      expect(screen.getByText('settings page')).toBeInTheDocument();
    } else {
      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, {once: true}));
      await act(async () => {
        window.history.back();
        await popped;
      });
      await waitFor(() => expect(window.location.pathname).toBe('/'));
    }
    await page.release();
    expect(takeArrival('new', 'draft')).toBe(false);
    expect(startTextOf('new')).toBe(TEXT);
  });
});
