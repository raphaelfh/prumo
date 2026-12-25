import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {RunFormSkeleton, RunScreenSkeleton} from '@/components/runs/RunScreenSkeleton';
import {t} from '@/lib/copy';

import {PageSkeleton, ShellSkeleton} from './RouteSkeleton';

describe('route-level loading shapes', () => {
  it.each([
    ['ShellSkeleton', <ShellSkeleton key="a" />, t('common', 'loading')],
    ['PageSkeleton', <PageSkeleton key="b" label="Loading project" />, 'Loading project'],
    ['RunFormSkeleton', <RunFormSkeleton key="c" label="Loading template" />, 'Loading template'],
  ])('%s is a named busy status made of skeleton blocks, not a spinner', (_n, node, name) => {
    const {container} = render(node);
    expect(screen.getByRole('status', {name})).toHaveAttribute('aria-busy', 'true');
    expect(container.querySelectorAll('.animate-pulse').length).toBeGreaterThan(3);
    expect(container.querySelector('.animate-spin')).toBeNull();
  });

  it('RunScreenSkeleton lays out the split workspace: header, form column, reader pane', () => {
    const {container} = render(<RunScreenSkeleton />);
    expect(screen.getByRole('status', {name: t('pages', 'extractionScreenLoading')})).toBeInTheDocument();
    expect(container.querySelector('.animate-spin')).toBeNull();
    expect(container.querySelector('.lg\\:block')).not.toBeNull();
  });

  it('PageSkeleton is the section body only: no header bar of its own', () => {
    const {container} = render(<PageSkeleton />);
    expect(container.querySelector('.h-12')).toBeNull();
  });

  it('ShellSkeleton follows the frame: a full-height sidebar column beside header and body', () => {
    render(<ShellSkeleton />);
    const root = screen.getByRole('status');
    expect(root).not.toHaveClass('flex-col');
    const [sidebar, column] = Array.from(root.children);
    expect(root.children).toHaveLength(2);
    expect(sidebar).toHaveClass('hidden', 'w-[280px]', 'lg:flex');
    // The 48px top row holds a block at the toggle's place.
    expect(sidebar.firstElementChild).toHaveClass('h-12', 'px-3');
    expect(sidebar.firstElementChild!.firstElementChild).toHaveClass('h-7', 'w-7');
    expect(column).toHaveClass('flex-col');
    expect(column.firstElementChild).toHaveClass('h-12', 'border-b');
  });
});
