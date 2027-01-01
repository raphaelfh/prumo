/** The keys of a title/abstract record, with the bar that shows why they wait. */
import {act, fireEvent, render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {AnswerBar} from '@/components/screening/title/AnswerBar';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {useNavigationShortcuts} from '@/hooks/useNavigationShortcuts';
import {setSingleKeys} from '@/lib/singleKeys';
import {useAnswerKeys, type AnswerKeysOptions} from '../useAnswerKeys';

const on = {
  onAnswer: vi.fn(),
  onRetry: vi.fn(),
  onUndo: vi.fn(),
  onNext: vi.fn(),
  onPrevious: vi.fn(),
  onLookAgain: vi.fn(),
  onBack: vi.fn(),
  onKeys: vi.fn(),
};
const {onRetry, ...reading} = on;

function Shell() {
  useNavigationShortcuts({projectId: 'p1', onToggleSidebar: () => {}, onOpenProjectSwitcher: () => {}});
  return null;
}

function Screen(props: Partial<AnswerKeysOptions>) {
  const options = {subject: 'r1', openView: null, ...reading, ...props};
  const {give, waits} = useAnswerKeys(options);
  return (
    <>
      <textarea aria-label="Note" />
      <AnswerBar
        answers={{onAnswer: give, offered: options.offered, keep: options.keep}}
        waits={waits}
        saving={false}
      />
    </>
  );
}

const ui = (props: Partial<AnswerKeysOptions> = {}, extra?: React.ReactNode) => (
  <MemoryRouter>
    <Shell />
    <Screen {...props} />
    {extra}
  </MemoryRouter>
);

const later = (ms: number) => act(() => vi.advanceTimersByTime(ms));
/** Renders a record and lets its quiet pass. */
function show(props?: Partial<AnswerKeysOptions>, extra?: React.ReactNode) {
  const view = render(ui(props, extra));
  later(400);
  return view;
}
const press = (key: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(document.body, {key, ...init});
const answers = () => on.onAnswer.mock.calls.map(([answer]) => answer);

beforeEach(() => {
  vi.useFakeTimers({toFake: ['performance', 'setTimeout', 'clearTimeout']});
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

describe('useAnswerKeys: one press, one answer', () => {
  it.each([
    ['e', 'exclude'],
    ['m', 'maybe'],
    ['i', 'include'],
  ])('%s answers %s', (key, answer) => {
    show();
    press(key);
    expect(answers()).toEqual([answer]);
  });

  it('a held key calls the answer once', () => {
    show();
    press('e');
    for (let i = 0; i < 20; i += 1) {
      later(50);
      press('e', {repeat: true});
    }
    expect(answers()).toEqual(['exclude']);
  });

  it.each([
    ['a double press', 2],
    ['five quick presses', 5],
  ])('%s calls the answer once, though the next record opens at the first', (_, times) => {
    const {rerender} = show();
    for (let i = 0; i < times; i += 1) {
      press('e');
      rerender(ui({subject: 'r2'}));
      later(150);
    }
    expect(answers()).toEqual(['exclude']);
  });

  it('a double click calls the answer once', () => {
    show();
    const exclude = screen.getByRole('button', {name: 'Exclude'});
    fireEvent.click(exclude);
    later(100);
    fireEvent.click(exclude);
    expect(answers()).toEqual(['exclude']);
  });

  it('takes the same key every 400 ms, one record each', () => {
    const {rerender} = show();
    for (let i = 2; i < 7; i += 1) {
      press('i');
      rerender(ui({subject: `r${i}`}));
      later(400);
    }
    expect(answers()).toHaveLength(5);
  });

  it('refuses every answer while the text is not on screen', () => {
    show({subject: null});
    press('i');
    fireEvent.click(screen.getByRole('button', {name: 'Include'}));
    expect(answers()).toEqual([]);
  });

  it('answers nothing while a note is typed', () => {
    show();
    fireEvent.keyDown(screen.getByRole('textbox', {name: 'Note'}), {key: 'e'});
    expect(answers()).toEqual([]);
  });

  it('an answer that is not offered has no key', () => {
    show({offered: ['exclude', 'include']});
    press('m');
    expect(answers()).toEqual([]);
  });
});

describe('useAnswerKeys: when the keys wait', () => {
  it.each(['Setup', 'Methods', 'Keys'])('with %s open they call nothing, the line says why, the buttons work', (view) => {
    show({openView: view});
    for (const key of ['e', 'm', 'i', 'u', 'j', 'k', 'b', 'Enter', 'Escape']) press(key);
    for (const call of Object.values(on)) expect(call).not.toHaveBeenCalled();
    expect(screen.getByText(`Answer keys wait while ${view} is open. Esc closes it.`)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', {name: 'Include'}));
    expect(answers()).toEqual(['include']);
    press('?', {shiftKey: true});
    expect(on.onKeys).toHaveBeenCalledOnce();
  });

  it('says nothing of keys on a touch screen', () => {
    const media = vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) => ({matches: query === '(pointer: coarse)', addEventListener: vi.fn(), removeEventListener: vi.fn()}) as unknown as MediaQueryList,
    );
    show({openView: 'Setup'});
    expect(screen.queryByText(/Answer keys wait/)).toBeNull();
    media.mockRestore();
  });

  it('with a menu open they call nothing and the line says why, until it closes', async () => {
    show(
      {},
      <DropdownMenu>
        <DropdownMenuTrigger>Views</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem>Full text</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    const why = 'Answer keys wait while a menu or dialog is open. Esc closes it.';
    expect(screen.queryByText(why)).toBeNull();

    // `act` awaited: the observer of the page speaks in a microtask.
    await act(async () => void fireEvent.keyDown(screen.getByRole('button', {name: 'Views'}), {key: 'Enter'}));
    expect(screen.getByRole('menu')).toBeInTheDocument();
    for (const key of ['e', 'm', 'i']) press(key);
    expect(answers()).toEqual([]);
    expect(screen.getByText(why)).toBeInTheDocument();

    await act(async () => void fireEvent.keyDown(screen.getByRole('menu'), {key: 'Escape'}));
    expect(screen.queryByText(why)).toBeNull();
    press('i');
    expect(answers()).toEqual(['include']);
  });

  it('G E and G R call nothing, and the letter works again after the time is over', () => {
    show();
    press('g');
    press('e');
    press('g');
    press('r');
    expect(answers()).toEqual([]);
    press('g');
    later(1600);
    press('e');
    expect(answers()).toEqual(['exclude']);
  });

  it('with single keys off only Enter and Esc work, and the line gives no reason', () => {
    setSingleKeys(false);
    show({keep: 'exclude', openView: null});
    for (const key of ['e', 'm', 'i', 'u', 'j', 'k', 'b']) press(key);
    press('?', {shiftKey: true});
    for (const call of Object.values(on)) expect(call).not.toHaveBeenCalled();
    press('Escape');
    expect(on.onBack).toHaveBeenCalledOnce();
    press('Enter');
    expect(answers()).toEqual(['exclude']);
  });
});

describe('useAnswerKeys: the other keys', () => {
  it('U, J, K, B, ? and Esc each do their one thing, once while held', () => {
    show();
    const keys = [
      ['u', on.onUndo],
      ['j', on.onNext],
      ['k', on.onPrevious],
      ['b', on.onLookAgain],
      ['Escape', on.onBack],
    ] as const;
    for (const [key, call] of keys) {
      press(key);
      press(key, {repeat: true});
      expect(call).toHaveBeenCalledOnce();
    }
    press('?', {shiftKey: true});
    expect(on.onKeys).toHaveBeenCalledOnce();
    expect(answers()).toEqual([]);
  });

  it('Enter keeps the answer that stands, after the quiet', () => {
    render(ui({keep: 'maybe'}));
    press('Enter');
    expect(answers()).toEqual([]);
    later(400);
    press('Enter');
    expect(answers()).toEqual(['maybe']);
  });

  it('Enter is Retry while an answer is not saved, and the click of a focused button', () => {
    show({onRetry, keep: 'maybe'});
    press('Enter');
    expect(onRetry).toHaveBeenCalledOnce();
    fireEvent.keyDown(screen.getByRole('button', {name: 'Include'}), {key: 'Enter'});
    expect(onRetry).toHaveBeenCalledOnce();
    expect(answers()).toEqual([]);
  });
});
