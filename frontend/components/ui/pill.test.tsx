/**
 * Tabs, ToggleGroup and the hand-rolled tablists share ONE pill look (pill.ts).
 * jsdom has no layout: this pins the class contract and that roles, aria-selected
 * and arrow-key navigation still work on top of it.
 */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';

import {PILL} from './pill';
import {Tabs, TabsList, TabsTrigger} from './tabs';
import {ToggleGroup, ToggleGroupItem} from './toggle-group';

const has = (el: HTMLElement, ...cls: string[]) => cls.forEach((c) => expect(el.className.split(/\s+/)).toContain(c));

describe('pill', () => {
  it('is fully round, borderless, with three distinguishable levels and one weight', () => {
    const cls = PILL.split(/\s+/);
    expect(cls).toContain('rounded-full');
    expect(cls.some((c) => c === 'border' || c.startsWith('underline') || c.startsWith('shadow'))).toBe(false);
    expect(PILL).toContain('hover:bg-foreground/[0.06]');
    expect(PILL).toContain('bg-foreground/10');
    // One weight in every state: a weight change on selection would shift the row.
    expect(cls.filter((c) => c.startsWith('font-'))).toEqual(['font-medium']);
    // Painted 28px, 36px on touch, reaching 44px through after:.
    expect(cls).toEqual(expect.arrayContaining(['h-7', '[@media(pointer:coarse)]:h-9', '[@media(pointer:coarse)]:after:h-11']));
    // Selection is a fill, focus is a ring.
    expect(cls).toContain('focus-visible:ring-2');
  });

  it('in forced colours what is inside the chosen one gives up its own ink and its own fill', () => {
    const inside = PILL.split(/\s+/).filter((c) => c.startsWith('forced-colors:') && c.includes('_*]'));
    expect(inside.map((c) => c.split(']:').at(-1))).toEqual(['text-[HighlightText]!', 'bg-transparent!']);
  });

  it('Tabs: pills in a plain list, roles and arrow keys intact', async () => {
    render(
      <Tabs defaultValue="a">
        <TabsList>
          <TabsTrigger value="a">Alpha</TabsTrigger>
          <TabsTrigger value="b">Beta</TabsTrigger>
        </TabsList>
      </Tabs>,
    );
    const list = screen.getByRole('tablist');
    expect(list.className).not.toMatch(/\bbg-/);
    expect(list.className).not.toMatch(/\brounded/);
    const alpha = screen.getByRole('tab', {name: 'Alpha'});
    has(alpha, 'rounded-full');
    expect(alpha).toHaveAttribute('aria-selected', 'true');
    await userEvent.click(alpha);
    await userEvent.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', {name: 'Beta'})).toHaveFocus();
  });

  it('ToggleGroup items are pills too', () => {
    render(
      <ToggleGroup type="single" defaultValue="a">
        <ToggleGroupItem value="a">A</ToggleGroupItem>
      </ToggleGroup>,
    );
    has(screen.getByRole('radio', {name: 'A'}), 'rounded-full');
  });
});
