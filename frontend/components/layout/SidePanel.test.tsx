/**
 * The page's right panel inside the real `AppShell`. The frame's width is a
 * stub: jsdom lays nothing out.
 */
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {Keyboard, ListChecks, Trash2} from 'lucide-react';
import {MemoryRouter, Route, Routes} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const auth = vi.hoisted(() => ({userId: 'u1'}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({user: {id: auth.userId}, session: null, loading: false, signOut: vi.fn()}),
}));
vi.mock('@/services/projectSettingsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectSettingsService')>()),
  loadUserProfile: () => new Promise(() => {}),
}));
vi.mock('@/components/layout/SidebarFooter', () => ({SidebarFooter: () => null}));
vi.mock('@/components/navigation/NotificationCenter', () => ({NotificationCenter: () => null}));
vi.mock('@/hooks/useProjectsQuery', () => ({
  useProjectsQuery: () => ({data: [], isLoading: false, isError: false, refetch: vi.fn()}),
}));
vi.mock('@/hooks/useProjectMemberRole', () => ({
  useProjectMemberRole: () => ({role: 'manager', isManager: true, loading: false}),
}));

import {AppShell} from '@/components/layout/AppShell';
import {PIN_ROOM} from '@/components/layout/pinRoom';
import {SidePanel} from '@/components/layout/SidePanel';
import {TooltipProvider} from '@/components/ui/tooltip';
import {SidebarProvider} from '@/contexts/SidebarContext';
import {useSidePanel} from '@/hooks/useSidePanel';
import {t} from '@/lib/copy';

function Page() {
  const panel = useSidePanel('duplicates');
  return (
    <div>
      <button type="button" onClick={() => panel.show('keys')}>Page asks for keys</button>
      <SidePanel
        panel={panel}
        views={[
          {id: 'removed', label: 'Removed', icon: Trash2, content: <input aria-label="Find removed" />},
          {id: 'keys', label: 'Keys', icon: Keyboard, shortcut: ['?'], content: <p>Key list</p>},
        ]}
      />
    </div>
  );
}

/** A page with a main view, which it draws itself where the panel would cover it. */
function RecordPage() {
  const panel = useSidePanel('screening-record', {start: 'criteria', openFirst: true});
  return (
    <div>
      <button type="button" onClick={() => panel.show('setup')}>Setup</button>
      <SidePanel
        panel={panel}
        views={[
          {id: 'criteria', label: 'Criteria', icon: ListChecks, inPage: true, content: <button type="button">Edit criteria</button>},
          {id: 'setup', label: 'Set up', icon: Keyboard, content: <button type="button">Save</button>},
        ]}
      />
    </div>
  );
}

let frameWidth = 1440;
let media: string[] = [];
const matchMedia = window.matchMedia;
const offsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')!;

beforeEach(() => {
  localStorage.clear();
  auth.userId = 'u1';
  frameWidth = 1440;
  // A desktop window: `lg` and up.
  media = ['(min-width: 1024px)'];
  window.matchMedia = (query) => ({
    ...matchMedia(query),
    matches: media.includes(query),
    addEventListener: (_: string, listener: () => void) => mediaListeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => mediaListeners.delete(listener),
  }) as unknown as MediaQueryList;
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
    configurable: true,
    get(this: HTMLElement) {
      return this.dataset.testid === 'app-shell' ? frameWidth : 0;
    },
  });
});

const mediaListeners = new Set<() => void>();
const COVER = '(max-width: 799px), (max-height: 500px) and (pointer: coarse)';

afterEach(() => {
  window.matchMedia = matchMedia;
  mediaListeners.clear();
  Object.defineProperty(HTMLElement.prototype, 'offsetWidth', offsetWidth);
  delete (HTMLElement.prototype as unknown as {clientWidth?: number}).clientWidth;
});

const tree = (page = <Page />) => (
  <QueryClientProvider client={new QueryClient()}>
  <TooltipProvider>
    <SidebarProvider>
      <MemoryRouter initialEntries={['/projects/p1']}>
        <Routes>
          <Route element={<AppShell />}>
            <Route path="/projects/:projectId" element={page} />
          </Route>
        </Routes>
      </MemoryRouter>
    </SidebarProvider>
  </TooltipProvider>
  </QueryClientProvider>
);

const toggle = () => screen.getByRole('button', {name: t('layout', 'sidePanelToggle')});
const panel = () => screen.queryByRole('complementary', {name: /Removed|Keys|Side panel/});
const shell = () => screen.getByTestId('app-shell');
// jsdom is not a Mac: `mod` is Ctrl.
const chord = () => fireEvent.keyDown(window, {key: 'b', ctrlKey: true, shiftKey: true});
const resize = (width: number) => {
  frameWidth = width;
  act(() => {
    window.dispatchEvent(new Event('resize'));
  });
};
const cover = (on: boolean) => {
  media = on ? [COVER] : ['(min-width: 1024px)'];
  act(() => mediaListeners.forEach((listener) => listener()));
};

describe('SidePanel with a main view', () => {
  const record = () => screen.getByRole('complementary', {name: /Criteria|Set up/});
  const setup = () => screen.getByRole('button', {name: 'Setup', hidden: true});
  const shown = (name: string) => screen.queryByRole('heading', {name});
  /** What the page itself hears of Escape. */
  const heard = vi.fn((event: KeyboardEvent) => event.key);
  beforeEach(() => {
    heard.mockClear();
    window.addEventListener('keydown', heard);
  });
  afterEach(() => window.removeEventListener('keydown', heard));

  it('Criteria open, Setup, then Esc: Criteria is back, and what opened Setup has the focus', async () => {
    const user = userEvent.setup();
    render(tree(<RecordPage />));
    expect(shown('Criteria')).toBeVisible();
    await user.click(setup());
    expect(shown('Set up')).toHaveFocus();

    screen.getByRole('button', {name: 'Save'}).focus();
    await user.keyboard('{Escape}');
    expect(shown('Criteria')).toBeVisible();
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(setup()).toHaveFocus();
    expect(heard).not.toHaveBeenCalled();
  });

  it('closed, Setup, then Esc: closed', async () => {
    const user = userEvent.setup();
    render(tree(<RecordPage />));
    await user.click(toggle());
    await user.click(setup());
    expect(shown('Set up')).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(setup()).toHaveFocus();
  });

  it('Esc on Criteria reaches the page', async () => {
    const user = userEvent.setup();
    render(tree(<RecordPage />));
    screen.getByRole('button', {name: 'Edit criteria'}).focus();
    await user.keyboard('{Escape}');
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0][0]).toMatchObject({key: 'Escape', defaultPrevented: false});
    expect(shown('Criteria')).toBeVisible();
  });

  it('a visit chosen in the panel, then the toggle: closed, and the toggle has the focus', async () => {
    const user = userEvent.setup();
    render(tree(<RecordPage />));
    await user.click(within(record()).getByRole('button', {name: 'Criteria'}));
    await user.click(screen.getByRole('menuitemradio', {name: 'Set up'}));
    expect(shown('Set up')).toHaveFocus();
    chord();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(toggle()).toHaveFocus();
  });

  it('mod+B from a visit closes the panel, so that the sidebar has room', async () => {
    const user = userEvent.setup();
    frameWidth = 1024;
    render(tree(<RecordPage />));
    await user.click(setup());
    expect(shell()).toHaveAttribute('data-rail', 'hidden');
    await user.keyboard('{Control>}b{/Control}');
    expect(shell()).toHaveAttribute('data-rail', 'shown');
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
  });

  it('an in-page view neither covers nor blocks the page under 800', async () => {
    const user = userEvent.setup();
    cover(true);
    render(tree(<RecordPage />));
    const main = shell().querySelector('main')!;
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    setup().focus();
    await user.click(toggle());
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(main).not.toHaveAttribute('inert');
    // The page draws it: the panel holds no second copy.
    expect(screen.queryByRole('complementary', {name: /Criteria|Set up/})).toBeNull();
    expect(screen.queryByText('Edit criteria')).toBeNull();
    expect(setup()).toHaveFocus();

    // The others cover it as anywhere else, and leave to where it was.
    await user.click(setup());
    expect(main).toHaveAttribute('inert');
    expect(shown('Set up')).toHaveFocus();
    await user.click(screen.getByRole('button', {name: t('layout', 'sidePanelClose')}));
    expect(main).not.toHaveAttribute('inert');
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    expect(setup()).toHaveFocus();
  });

  it('crossing 800 hands an in-page view over to the page, and takes it back', async () => {
    render(tree(<RecordPage />));
    expect(shown('Criteria')).toBeVisible();
    cover(true);
    expect(screen.queryByText('Edit criteria')).toBeNull();
    expect(shell().querySelector('main')).not.toHaveAttribute('inert');
    cover(false);
    await waitFor(() => expect(shown('Criteria')).toBeVisible());
    expect(screen.getByRole('button', {name: 'Edit criteria'})).toBeVisible();
  });
});

describe('SidePanel', () => {
  it('never opens by itself; the toggle and mod+Shift+B open and close it, focus left alone', async () => {
    const user = userEvent.setup();
    render(tree());
    expect(panel()).toBeNull();
    const button = toggle();
    expect(screen.getByTestId('pinned-toggle-right')).toContainElement(button);
    screen.getByRole('button', {name: 'Page asks for keys'}).focus();

    await user.click(button);
    expect(panel()).toBeVisible();
    expect(toggle()).toBe(button);
    expect(screen.getByRole('button', {name: 'Page asks for keys'})).toHaveFocus();

    chord();
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    fireEvent.keyDown(window, {key: 'b', ctrlKey: true, shiftKey: true, repeat: true});
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
  });

  it('lists the views with name and key when nothing is chosen, and focuses the chosen heading', async () => {
    const user = userEvent.setup();
    render(tree());
    await user.click(toggle());

    const list = within(panel()!).getByRole('list');
    expect(within(list).getAllByRole('button')).toHaveLength(2);
    expect(within(list).getByRole('button', {name: /Keys/})).toHaveTextContent('?');
    expect(screen.queryByLabelText('Find removed')).toBeNull();

    await user.click(within(list).getByRole('button', {name: /Removed/}));
    expect(screen.getByRole('heading', {name: 'Removed'})).toHaveFocus();
    expect(screen.getByLabelText('Find removed')).toBeVisible();

    await user.click(within(panel()!).getByRole('button', {name: 'Removed'}));
    await user.click(screen.getByRole('menuitemradio', {name: /Keys/}));
    expect(screen.getByRole('heading', {name: 'Keys'})).toHaveFocus();
    expect(screen.getByLabelText('Find removed')).not.toBeVisible();
  });

  it('opens on a view the page asks for, and focuses its heading', async () => {
    const user = userEvent.setup();
    render(tree());
    await user.click(screen.getByRole('button', {name: 'Page asks for keys'}));
    expect(panel()).toBeVisible();
    expect(screen.getByRole('heading', {name: 'Keys'})).toHaveFocus();
  });

  it('keeps typed text through close and reopen, and returns focus from inside to the toggle', async () => {
    const user = userEvent.setup();
    render(tree());
    await user.click(toggle());
    await user.click(within(panel()!).getByRole('button', {name: /Removed/}));
    await user.type(screen.getByLabelText('Find removed'), 'cohort');

    chord();
    expect(toggle()).toHaveFocus();
    chord();
    expect(screen.getByLabelText('Find removed')).toHaveValue('cohort');
  });

  it('closes on Escape, but leaves Escape to a field', async () => {
    const user = userEvent.setup();
    render(tree());
    await user.click(toggle());
    await user.click(within(panel()!).getByRole('button', {name: /Removed/}));

    screen.getByLabelText('Find removed').focus();
    await user.keyboard('{Escape}');
    expect(toggle()).toHaveAttribute('aria-pressed', 'true');

    screen.getByRole('heading', {name: 'Removed'}).focus();
    await user.keyboard('{Escape}');
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(toggle()).toHaveFocus();
  });

  it('takes the sidebar aside when the content would get under 480, without saving it', async () => {
    const user = userEvent.setup();
    render(tree());
    await user.click(toggle());
    expect(shell()).toHaveAttribute('data-rail', 'shown');

    resize(1024);
    expect(shell()).toHaveAttribute('data-rail', 'hidden');
    expect(localStorage.getItem('prumo:sidebar:collapsed')).toBe('false');
    expect(screen.getByRole('separator', {name: t('layout', 'sidePanelResize')})).toHaveAttribute('aria-valuemax', '512');

    resize(1440);
    expect(shell()).toHaveAttribute('data-rail', 'shown');
    resize(1024);
    chord();
    expect(shell()).toHaveAttribute('data-rail', 'shown');
  });

  it('mod+B while the sidebar stepped aside opens it and closes the panel', async () => {
    const user = userEvent.setup();
    frameWidth = 1024;
    render(tree());
    await user.click(toggle());
    expect(shell()).toHaveAttribute('data-rail', 'hidden');

    await user.keyboard('{Control>}b{/Control}');
    expect(shell()).toHaveAttribute('data-rail', 'shown');
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(localStorage.getItem('prumo:sidebar:collapsed')).toBe('false');
  });

  it('does not flicker when the sidebar was measured wider than what is saved', async () => {
    // Mid-drag, or when the browser refuses storage: the saved width is not the shown one.
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        return this.matches('#sidebar [data-resizable-content]') ? 330 : 0;
      },
    });
    const user = userEvent.setup();
    frameWidth = 1100;
    render(tree());
    await user.click(toggle());
    expect(shell()).toHaveAttribute('data-rail', 'hidden');
    await waitFor(() => expect(document.getElementById('sidebar')).toBeNull());

    // Measured again once it is gone: it must not come back only to leave.
    resize(1100);
    expect(document.getElementById('sidebar')).toBeNull();
  });

  it('gives the header its room back only while no docked panel is under the toggle', async () => {
    const user = userEvent.setup();
    render(tree());
    const rightSlot = () => screen.getByRole('banner').querySelector('.ml-auto.shrink-0')!;
    const room = PIN_ROOM.headerRight.split(' ');
    expect(rightSlot()).toHaveClass(...room);

    await user.click(toggle());
    for (const className of room) expect(rightSlot()).not.toHaveClass(className);
    cover(true);
    expect(rightSlot()).toHaveClass(...room);
  });

  it('covers the page under 800 with Close, on the same content tree', async () => {
    const user = userEvent.setup();
    render(tree());
    await user.click(toggle());
    await user.click(within(panel()!).getByRole('button', {name: /Removed/}));
    const input = screen.getByLabelText('Find removed');
    await user.type(input, 'cohort');
    expect(screen.queryByRole('button', {name: t('layout', 'sidePanelClose')})).toBeNull();

    cover(true);
    expect(screen.getByLabelText('Find removed')).toBe(input);
    expect(input).toHaveValue('cohort');
    expect(input).toHaveFocus();
    expect(panel()).toHaveClass('absolute', 'top-12');
    expect(screen.queryByRole('separator', {name: t('layout', 'sidePanelResize')})).toBeNull();

    await user.click(screen.getByRole('button', {name: t('layout', 'sidePanelClose')}));
    expect(toggle()).toHaveAttribute('aria-pressed', 'false');
    expect(toggle()).toHaveFocus();
    // Nothing slides here, so the page is back at once.
    expect(input).not.toBeVisible();
  });

  it('resizes by keyboard the way the arrow points, resets on a double-click, and comes back as left', async () => {
    const user = userEvent.setup();
    const first = render(tree());
    await user.click(toggle());
    const handle = () => screen.getByRole('separator', {name: t('layout', 'sidePanelResize')});
    const width = () => handle().getAttribute('aria-valuenow');
    expect(handle().className).toContain('[@media(pointer:coarse)]:w-11');

    fireEvent.keyDown(handle(), {key: 'ArrowLeft'});
    expect(width()).toBe('376');
    fireEvent.keyDown(handle(), {key: 'Home'});
    expect(width()).toBe('320');
    fireEvent.doubleClick(handle());
    expect(width()).toBe('360');

    fireEvent.keyDown(handle(), {key: 'End'});
    expect(width()).toBe('580');
    first.unmount();
    render(tree());
    expect(panel()).toBeVisible();
    expect(width()).toBe('580');
  });

  it('does not give a second person the first one\'s width or open state', async () => {
    const user = userEvent.setup();
    const first = render(tree());
    await user.click(toggle());
    fireEvent.keyDown(screen.getByRole('separator', {name: t('layout', 'sidePanelResize')}), {key: 'End'});
    first.unmount();

    auth.userId = 'u2';
    render(tree());
    expect(panel()).toBeNull();
    await user.click(toggle());
    expect(screen.getByRole('separator', {name: t('layout', 'sidePanelResize')})).toHaveAttribute('aria-valuenow', '360');
  });

  describe('while it covers the page', () => {
    const page = () => shell().querySelector('main')!;
    const opener = () => within(page()).getByText('Page asks for keys');

    it('makes the page behind inert, takes the focus, and gives both back on Close', async () => {
      const user = userEvent.setup();
      cover(true);
      render(tree());
      expect(page()).not.toHaveAttribute('inert');
      await user.click(opener());
      expect(page()).toHaveAttribute('inert');
      expect(screen.getByRole('heading', {name: 'Keys'})).toHaveFocus();

      // A browser refuses the focus while the page is still inert; jsdom does not.
      const inertAtFocus: boolean[] = [];
      opener().addEventListener('focus', () => inertAtFocus.push(page().hasAttribute('inert')));
      await user.click(screen.getByRole('button', {name: t('layout', 'sidePanelClose')}));
      expect(page()).not.toHaveAttribute('inert');
      expect(opener()).toHaveFocus();
      expect(inertAtFocus).toEqual([false]);
    });

    it('takes the focus from the toggle too, on the list of views', async () => {
      const user = userEvent.setup();
      cover(true);
      render(tree());
      opener().focus();
      await user.click(toggle());
      expect(screen.getByRole('heading', {name: t('layout', 'sidePanelViews')})).toHaveFocus();
      await user.keyboard('{Escape}');
      expect(opener()).toHaveFocus();
    });

    it('returns to the toggle when what opened it is gone', async () => {
      const user = userEvent.setup();
      cover(true);
      render(tree());
      await user.click(opener());
      opener().setAttribute('disabled', '');
      await user.click(screen.getByRole('button', {name: t('layout', 'sidePanelClose')}));
      expect(toggle()).toHaveFocus();
    });

    it('frees the page when the window widens or the page goes', async () => {
      const user = userEvent.setup();
      render(tree());
      await user.click(toggle());
      expect(page()).not.toHaveAttribute('inert');
      cover(true);
      expect(page()).toHaveAttribute('inert');
      cover(false);
      expect(page()).not.toHaveAttribute('inert');
      expect(toggle()).toHaveAttribute('aria-pressed', 'true');
    });

    it('never loads already open, and keeps what is remembered for a wide window', async () => {
      const user = userEvent.setup();
      const first = render(tree());
      await user.click(opener());
      first.unmount();

      cover(true);
      const second = render(tree());
      expect(panel()).toBeNull();
      expect(page()).not.toHaveAttribute('inert');
      second.unmount();

      cover(false);
      render(tree());
      expect(panel()).toBeVisible();
    });
  });
});
