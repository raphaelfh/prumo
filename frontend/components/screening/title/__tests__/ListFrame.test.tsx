/** What stands over the rows comes and goes, and the row under the pointer or the focus stays where it is. */
import {act, render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/components/screening/title/RecordRows', () => ({UnsavedLine: () => null}));

import {ListFrame} from '@/components/screening/title/ListFrame';

let tell = () => {};
/** jsdom has no layout: the height of the lines. */
let height = 0;

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(callback: () => void) {
        tell = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(() => height);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function show() {
  height = 28;
  render(
    <MemoryRouter>
      <ListFrame projectId="p1" title="2 left" lines={<p>Checking</p>}>
        <div data-record-scroller="">
          <button>Record 1</button>
        </div>
      </ListFrame>
    </MemoryRouter>,
  );
  const scroller = document.querySelector<HTMLElement>('[data-record-scroller]')!;
  scroller.scrollTop = 100;
  const lines = screen.getByText('Checking').parentElement!.parentElement!;
  const become = (next: number) => {
    height = next;
    act(() => tell());
  };
  return {scroller, lines, become};
}

describe('ListFrame', () => {
  it('a line that goes leaves its room while the focus is in the list, and gives it back after', async () => {
    const {lines, become} = show();
    screen.getByRole('button').focus();
    become(0);
    expect(lines.style.minHeight).toBe('28px');
    act(() => screen.getByRole('heading').focus());
    await vi.waitFor(() => expect(lines.style.minHeight).toBe(''));
  });

  it('a line that comes scrolls the list by its height', () => {
    const {scroller, become} = show();
    screen.getByRole('button').focus();
    become(56);
    expect(scroller.scrollTop).toBe(128);
    // One in the room that was left moves nothing.
    become(28);
    become(56);
    expect(scroller.scrollTop).toBe(128);
  });

  it('with nobody in the list it takes and gives the room at once', () => {
    const {scroller, lines, become} = show();
    become(56);
    become(0);
    expect(scroller.scrollTop).toBe(100);
    expect(lines.style.minHeight).toBe('');
  });
});
