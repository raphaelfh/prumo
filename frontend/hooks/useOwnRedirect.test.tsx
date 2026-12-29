/** In the browser's own history: a page that redirects itself, and a press on one that is not drawn yet. */
import {render, screen, waitFor} from '@testing-library/react';
import {Suspense, use, useEffect, useState} from 'react';
import {BrowserRouter, Route, Routes, useNavigate, type NavigateFunction} from 'react-router';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {held} from '@/test/helpers/held';

import {useOwnRedirect} from './useOwnRedirect';

let drawn: ReturnType<typeof held>;
let navigate: NavigateFunction;
let answer: (view: string) => void;

function Opening() {
  const go = useNavigate();
  const [view, setView] = useState<string | null>(null);
  useEffect(() => {
    navigate = go;
    answer = setView;
  }, [go]);
  useOwnRedirect(view, () => void go(`/${view}`, {replace: true}));
  return <p>Opening: {view ?? 'not known'}</p>;
}
function Settings() {
  use(drawn.promise);
  return <p>Settings</p>;
}

beforeEach(async () => {
  drawn = held();
  window.history.pushState(null, '', '/opening');
  render(
    <BrowserRouter>
      <Suspense fallback="Loading">
        <Routes>
          <Route path="/opening" element={<Opening />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/list" element={<p>List</p>} />
        </Routes>
      </Suspense>
    </BrowserRouter>,
  );
  // As in the browser: inside `act` React does not draw a page that waited, once another update came between.
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

/** Settings is pressed, and the answer comes while the page is still this one. */
async function pressThenAnswer() {
  void navigate('/settings');
  expect(window.location.pathname).toBe('/settings');
  answer('list');
  expect(await screen.findByText('Opening: list')).toBeInTheDocument();
  expect(window.location.pathname).toBe('/settings');
}

it('redirects when the answer comes', async () => {
  expect(window.location.pathname).toBe('/opening');
  answer('list');
  expect(await screen.findByText('List')).toBeInTheDocument();
  expect(window.location.pathname).toBe('/list');
});

it('leaves the address the person asked for, while its page is still being drawn', async () => {
  await pressThenAnswer();
  drawn.release();
  expect(await screen.findByText('Settings')).toBeInTheDocument();
  expect(window.location.pathname).toBe('/settings');
});

it('redirects after all when the person comes back before that page was drawn', async () => {
  await pressThenAnswer();
  window.history.back();
  expect(await screen.findByText('List')).toBeInTheDocument();
  await waitFor(() => expect(window.location.pathname).toBe('/list'));
});
