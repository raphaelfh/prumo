import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {TruncatedText} from '@/components/runs/header/TruncatedText';
import {TooltipProvider} from '@/components/ui/tooltip';

const TEXT = 'Heart study';

/** jsdom has no layout: the box's widths are given to it. As in a browser, a detached node has none. */
let widths: {scroll: number; client: number};
let observers: {hear: (entries: unknown[]) => void; targets: Set<Element>}[];

beforeEach(() => {
  observers = [];
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.isConnected ? widths.scroll : 0;
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
    return this.isConnected ? widths.client : 0;
  });
  vi.stubGlobal(
    'ResizeObserver',
    class {
      targets = new Set<Element>();
      constructor(callback: (entries: unknown[]) => void) {
        observers.push({hear: callback, targets: this.targets});
      }
      observe(target: Element) {
        this.targets.add(target);
      }
      unobserve(target: Element) {
        this.targets.delete(target);
      }
      disconnect() {
        this.targets.clear();
      }
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The observers that watch the text's node, or a node that has left the page, hear of a new size. */
const resize = (scroll: number, client: number) =>
  act(() => {
    widths = {scroll, client};
    // Not by text: an open tooltip repeats it.
    const node = document.querySelector('.truncate')!;
    for (const {hear, targets} of observers) {
      if ([...targets].some((target) => target === node || !target.isConnected)) hear([]);
    }
  });

const mount = (scroll: number, client: number) => {
  widths = {scroll, client};
  render(
    <TooltipProvider delayDuration={0}>
      <TruncatedText text={TEXT} />
    </TooltipProvider>,
  );
  return screen.getByText(TEXT);
};

describe('TruncatedText', () => {
  it('is a tab stop when the text is cut', () => {
    expect(mount(200, 40)).toHaveAttribute('tabindex', '0');
  });

  it.each([
    ['it fits', 40, 40],
    ['it is drawn for screen readers only (sr-only: a box of one pixel)', 200, 1],
  ])('has no tab stop, focus ring or tooltip when %s', async (_when, scroll, client) => {
    const node = mount(scroll, client);
    expect(node).not.toHaveAttribute('tabindex');
    expect(node.className).not.toContain('focus-visible');
    await userEvent.hover(node);
    await userEvent.tab();
    expect(node).not.toHaveFocus();
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('keeps one node, and hears of its size, through cut, fits and cut again', () => {
    const node = mount(40, 40);
    for (const [scroll, client, cut] of [
      [200, 40, true],
      [200, 30, true],
      [200, 200, false],
      [200, 40, true],
    ] as const) {
      resize(scroll, client);
      expect(screen.getByText(TEXT)).toBe(node);
      expect(node.hasAttribute('tabindex'), `${scroll} in ${client}`).toBe(cut);
    }
  });

  it('shows the whole text on hover and on focus once it is cut, and stops when it fits', async () => {
    const node = mount(40, 40);
    resize(200, 40);
    await userEvent.hover(node);
    expect(await screen.findByRole('tooltip')).toHaveTextContent(TEXT);
    await userEvent.unhover(node);
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();

    await userEvent.tab();
    expect(node).toHaveFocus();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(TEXT);
    resize(200, 200);
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument();
  });

  it('needs no TooltipProvider above it', async () => {
    widths = {scroll: 200, client: 40};
    render(<TruncatedText text={TEXT} />);
    await userEvent.tab();
    expect(await screen.findByRole('tooltip')).toHaveTextContent(TEXT);
  });
});
