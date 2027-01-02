/** In the browser's own history: what the guard writes into the address by itself never undoes a press. */
import {act, render, screen, waitFor} from '@testing-library/react';
import {useEffect} from 'react';
import {BrowserRouter, useLocation, useNavigate, type NavigateFunction} from 'react-router';
import {expect, it} from 'vitest';

import {ViewActive} from '@/contexts/ViewActiveContext';
import {PressBeforeEffects} from '@/test/helpers/PressBeforeEffects';

import {usePanelGuard} from './usePanelGuard';

const SOURCES = 'tab=articles&articlesTab=sources';
const ELSEWHERE = 'tab=overview';

let navigate: NavigateFunction;
let done: () => void;

function Sources() {
  const params = new URLSearchParams(useLocation().search);
  const panel = params.get('searchPanel');
  const guard = usePanelGuard({
    panel,
    isLost: panel === 'lost',
    unsaved: false,
    discard: () => {},
    fallbackFocus: () => null,
  });
  useEffect(() => {
    done = guard.done;
  });
  return <p>Panel: {guard.panel ?? 'none'}</p>;
}

/** Sources stays mounted while Articles is shown, and goes with its section. */
function Page() {
  const {search} = useLocation();
  const go = useNavigate();
  useEffect(() => {
    navigate = go;
  }, [go]);
  if (!search.includes('tab=articles')) return <p>Elsewhere</p>;
  return (
    <ViewActive value={search.includes('articlesTab=sources')}>
      <Sources />
    </ViewActive>
  );
}

const open = (at: string, press: string) => {
  window.history.pushState(null, '', `/projects/p1?${at}`);
  render(
    <BrowserRouter>
      <Page />
      <PressBeforeEffects at={press} to={ELSEWHERE} />
    </BrowserRouter>,
  );
};

it.each([
  {what: 'the list goes under a panel opened by its address', from: [ELSEWHERE], at: `${SOURCES}&searchPanel=paste`},
  {what: 'a panel whose text is gone leaves the address', from: [SOURCES], at: `${SOURCES}&searchPanel=lost`},
  {what: 'the panel kept under Articles is named again', from: [`${SOURCES}&searchPanel=paste`, 'tab=articles'], at: SOURCES},
])('another section, pressed before $what, stays', async ({from, at}) => {
  open(from[0], at);
  for (const next of [...from.slice(1), at]) await act(async () => void navigate(`?${next}`));
  expect(window.location.search).toBe(`?${ELSEWHERE}`);
  expect(screen.getByText('Elsewhere')).toBeInTheDocument();
});

it('an answer that comes after a press elsewhere closes the panel and moves nobody', async () => {
  window.history.pushState(null, '', `/projects/p1?${SOURCES}`);
  render(
    <BrowserRouter>
      <Page />
    </BrowserRouter>,
  );
  await act(async () => void navigate(`?${SOURCES}&searchPanel=paste`));
  // The press writes the address at once; the answer lands before its page is drawn.
  await act(async () => {
    void navigate('?tab=articles');
    done();
  });
  expect(window.location.search).toBe('?tab=articles');
  await act(async () => void navigate(-1));
  await waitFor(() => expect(window.location.search).toBe(`?${SOURCES}`));
  expect(screen.getByText('Panel: none')).toBeInTheDocument();
});
