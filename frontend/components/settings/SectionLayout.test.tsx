import {fireEvent, render, screen} from '@testing-library/react';
import {FileText, Search} from 'lucide-react';
import {describe, expect, it, vi} from 'vitest';

import {SectionLayout} from './SectionLayout';

const ITEMS = [
  {id: 'a', label: 'Alpha', icon: FileText},
  {id: 'b', label: 'Beta', icon: Search},
] as const;

function setup(props: Partial<Parameters<typeof SectionLayout<'a' | 'b'>>[0]> = {}) {
  const onSelect = vi.fn();
  render(
    <SectionLayout items={ITEMS} activeId="a" onSelect={onSelect} ariaLabel="Sections" {...props}>
      <p>Body</p>
    </SectionLayout>,
  );
  return {onSelect};
}

describe('SectionLayout', () => {
  it('renders one nav of buttons and marks only the active one as current', () => {
    setup();
    expect(screen.getByRole('navigation', {name: 'Sections'})).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Alpha'})).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', {name: 'Beta'})).not.toHaveAttribute('aria-current');
    expect(screen.getByText('Body')).toBeInTheDocument();
  });

  it('reports the chosen id', () => {
    const {onSelect} = setup();
    fireEvent.click(screen.getByRole('button', {name: 'Beta'}));
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('uses tab semantics when asked', () => {
    setup({tabs: true});
    expect(screen.getByRole('tablist', {name: 'Sections'})).toBeInTheDocument();
    expect(screen.getByRole('tab', {name: 'Alpha'})).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', {name: 'Beta'})).toHaveAttribute('aria-selected', 'false');
  });

  it('is one column below 42rem of room and a 44px target on a coarse pointer', () => {
    setup();
    const item = screen.getByRole('button', {name: 'Alpha'});
    expect(item.className).toContain('[@media(pointer:coarse)]:min-h-11');
    // The row direction flips only at the container breakpoint, never at a viewport one.
    const layout = item.closest('aside')!.parentElement!;
    expect(layout.className).toContain('flex-col');
    expect(layout.className).toContain('@[42rem]/section:flex-row');
    expect(layout.className).not.toMatch(/(^|\s)(sm|md|lg):/);
  });

  it('listed in the sidebar: a strip at every width, gone while the sidebar shows it', () => {
    setup({listedInSidebar: true});
    const aside = screen.getByRole('button', {name: 'Alpha'}).closest('aside')!;
    expect(aside.className).toContain('lg:group-data-[rail=shown]/shell:hidden');
    expect(aside.parentElement!.outerHTML).not.toContain('@[42rem]');
  });

  it('scrolls the strip so the active item is in view', () => {
    const scrollTo = vi.fn();
    const proto = HTMLElement.prototype;
    const original = Object.getOwnPropertyDescriptors(proto);
    Object.defineProperty(proto, 'scrollTo', {configurable: true, value: scrollTo});
    Object.defineProperty(proto, 'scrollWidth', {configurable: true, get: () => 600});
    Object.defineProperty(proto, 'clientWidth', {configurable: true, get: () => 300});
    Object.defineProperty(proto, 'offsetLeft', {configurable: true, get: () => 400});
    Object.defineProperty(proto, 'offsetWidth', {configurable: true, get: () => 100});
    try {
      setup({activeId: 'b'});
      expect(scrollTo).toHaveBeenCalledWith({left: 400 - (300 - 100) / 2});
    } finally {
      for (const key of ['scrollTo', 'scrollWidth', 'clientWidth', 'offsetLeft', 'offsetWidth']) {
        if (original[key]) Object.defineProperty(proto, key, original[key]);
        else delete (proto as unknown as Record<string, unknown>)[key];
      }
    }
  });

  it('shows a status after the label and marks the place in a scrolling page', () => {
    setup({
      items: [
        {id: 'a', label: 'Alpha', icon: FileText, status: <span>x2</span>},
        {id: 'b', label: 'Beta', icon: Search},
      ],
      current: 'location',
    });
    const alpha = screen.getByRole('button', {name: /Alpha/});
    expect(alpha).toContainElement(screen.getByText('x2'));
    expect(alpha).toHaveAttribute('aria-current', 'location');
    expect(screen.getByRole('button', {name: 'Beta'})).not.toHaveAttribute('aria-current');
  });
});
