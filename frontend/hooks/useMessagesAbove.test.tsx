/** Messages stand above the bar that is on screen. jsdom has no layout: the heights are given. */
import {act, render, screen} from '@testing-library/react';
import {useRef} from 'react';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';

import {AnswerBar} from '@/components/screening/title/AnswerBar';
import {useMessagesAbove} from '@/hooks/useMessagesAbove';

const reports = new Map<Element, () => void>();
const heights = new Map<Element, number>();
const floor = () => document.documentElement.style.getPropertyValue('--message-floor');

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(element: Element) {
        reports.set(element, () => this.callback([], this as unknown as ResizeObserver));
      }
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const height = heights.get(this) ?? 0;
    return new DOMRect(0, height && window.innerHeight - height, 300, height);
  });
});
afterEach(() => {
  reports.clear();
  heights.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const drawn = (element: Element, height: number) => {
  heights.set(element, height);
  act(() => reports.get(element)!());
};

function Bar({name}: {name: string}) {
  const ref = useRef<HTMLDivElement>(null);
  useMessagesAbove(ref);
  return <div ref={ref}>{name}</div>;
}

it('the answer bar lifts them by its height, and by that of why an answer was not saved', () => {
  const {container, unmount} = render(<AnswerBar answers={{onAnswer: () => {}}} />);
  drawn(container.firstElementChild!, 152);
  expect(floor()).toBe('152px');
  drawn(container.firstElementChild!, 190);
  expect(floor()).toBe('190px');
  unmount();
  expect(floor()).toBe('');
});

it('a bar in a hidden view does not take away what the one on screen says', () => {
  render(
    <>
      <Bar name="left" />
      <Bar name="shown" />
    </>,
  );
  const [left, shown] = [screen.getByText('left'), screen.getByText('shown')];
  drawn(left, 52);
  drawn(shown, 152);
  drawn(left, 0);
  expect(floor()).toBe('152px');
  drawn(shown, 0);
  expect(floor()).toBe('');
});
