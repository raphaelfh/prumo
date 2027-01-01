import {fireEvent, render, screen} from '@testing-library/react';
import {MemoryRouter, useLocation} from 'react-router';
import {expect, it, vi} from 'vitest';

import {TooltipProvider} from '@/components/ui/tooltip';

import {SameArticleButton} from '../SameArticleButton';

const {info} = vi.hoisted(() => ({info: vi.fn()}));
vi.mock('sonner', () => ({toast: {info}}));

function Here() {
  const {search, state} = useLocation();
  return <output>{JSON.stringify({search, state})}</output>;
}

const show = (count: number) =>
  render(
    <MemoryRouter initialEntries={['/projects/p1?tab=articles']}>
      <TooltipProvider>
        <SameArticleButton articleIds={Array.from({length: count}, (_, at) => `a${at + 1}`)} size="sm" />
        <Here />
      </TooltipProvider>
    </MemoryRouter>,
  );
const NAME = 'These are the same article';

it.each([2, 5])('with %i selected it opens their comparison, with the way back', (count) => {
  show(count);
  fireEvent.click(screen.getByRole('link', {name: NAME}));
  const {search, state} = JSON.parse(screen.getByRole('status').textContent ?? '');
  expect(new URLSearchParams(search).get('compare')?.split(',')).toHaveLength(count);
  expect(search).toMatch(/^\?tab=screening&screeningTab=duplicates&compare=a1,a2/);
  expect(state.returnTo).toBe('/projects/p1?tab=articles');
});

it.each([1, 6])('with %i selected it goes nowhere, and a press says how many it takes', (count) => {
  info.mockClear();
  show(count);
  const button = screen.getByRole('button', {name: NAME});
  expect(button).toHaveAttribute('aria-disabled', 'true');
  fireEvent.click(button);
  expect(info).toHaveBeenCalledWith('Select two to five articles');
});
