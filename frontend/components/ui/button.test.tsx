/**
 * Characterization tests for the button size scale.
 *
 * These pin what the scale renders. Assertions read the RENDERED className,
 * not `buttonVariants()`'s raw output: the raw cva string can contain two
 * classes that conflict (a base `[&_svg]:size-4` and a per-size
 * `[&_svg]:size-3.5`), and only `cn()` picks the winner — so a raw-string
 * assertion would pass whether or not the class ever applies.
 */

import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {Button} from './button';

const classesOf = (name: string): string[] =>
  screen.getByRole('button', {name}).className.split(/\s+/).filter(Boolean);

/** The height utility actually in effect — `h-*`, ignoring min-/max-/variants. */
const heightOf = (name: string): string | undefined =>
  classesOf(name).find((c) => /^h-\d/.test(c));

describe('button size scale', () => {
  it.each([
    ['default', 'h-10'],
    ['sm', 'h-7'],
    ['xs', 'h-6'],
    ['icon', 'h-7'],
    ['icon-xs', 'h-6'],
  ] as const)('size=%s renders %s', (size, expected) => {
    render(<Button size={size}>Go</Button>);
    expect(heightOf('Go')).toBe(expected);
  });

  it('wraps: the label takes a second line and the height follows it', () => {
    render(<Button wraps>Go</Button>);
    expect(heightOf('Go')).toBeUndefined();
    expect(classesOf('Go')).toEqual(expect.arrayContaining(['h-auto', 'min-h-7', 'whitespace-normal']));
    expect(classesOf('Go')).not.toContain('whitespace-nowrap');
    expect(screen.getByRole('button', {name: 'Go'}).className).not.toContain('(pointer:coarse)]:h-9');
  });

  it.each([
    ['icon', 'h-7', 'w-7'],
    ['icon-xs', 'h-6', 'w-6'],
  ] as const)('size=%s is square', (size, h, w) => {
    render(<Button size={size}>Go</Button>);
    const cls = classesOf('Go');
    expect(cls).toContain(h);
    expect(cls).toContain(w);
  });

  it.each([
    ['sm', 'h-9', 'px-3.5', 'text-sm'],
    ['xs', 'h-8', 'px-3', 'text-[13px]'],
  ] as const)(
    'size=%s PAINTS %s on a coarse pointer, not 44px, and reaches 44px through a transparent after: box',
    (size, h, px, text) => {
      render(<Button size={size}>Go</Button>);
      const cls = classesOf('Go');
      expect(cls).toContain(`[@media(pointer:coarse)]:${h}`);
      expect(cls).toContain(`[@media(pointer:coarse)]:${px}`);
      expect(cls).toContain(`[@media(pointer:coarse)]:${text}`);
      expect(cls).not.toContain('[@media(pointer:coarse)]:h-11');
      expect(cls).toEqual(expect.arrayContaining([
        'relative',
        '[@media(pointer:coarse)]:after:absolute',
        '[@media(pointer:coarse)]:after:h-11',
        '[@media(pointer:coarse)]:after:min-w-11',
      ]));
    },
  );

  it('size=default keeps its 40px on touch, inside a 44px target', () => {
    render(<Button size="default">Go</Button>);
    const cls = classesOf('Go');
    expect(cls).toContain('h-10');
    expect(cls).toContain('[@media(pointer:coarse)]:after:h-11');
    expect(cls).toContain('[@media(pointer:coarse)]:after:min-w-11');
  });

  it.each(['icon', 'icon-xs'] as const)(
    'size=%s paints a 36px square on touch (so hover and pressed fills are not 44px blocks) inside a 44px target',
    (size) => {
      render(<Button variant="ghost" size={size}>Go</Button>);
      const cls = classesOf('Go');
      expect(cls).toContain('[@media(pointer:coarse)]:h-9');
      expect(cls).toContain('[@media(pointer:coarse)]:w-9');
      expect(cls).not.toContain('[@media(pointer:coarse)]:h-11');
      expect(cls).toContain('[@media(pointer:coarse)]:after:h-11');
      expect(cls).toContain('[@media(pointer:coarse)]:after:min-w-11');
    },
  );

  it.each(['default', 'sm', 'xs', 'icon', 'icon-xs'] as const)('size=%s has the one button radius', (size) => {
    render(<Button size={size}>Go</Button>);
    const cls = classesOf('Go');
    expect(cls).toContain('rounded-lg');
    expect(cls.filter((c) => /^rounded-/.test(c))).toEqual(['rounded-lg']);
  });

  it('default: hover, active and aria-disabled states live in the primitive', () => {
    render(<Button>Go</Button>);
    expect(classesOf('Go')).toEqual(
      expect.arrayContaining(['hover:bg-primary-hover', 'active:bg-primary-hover', 'aria-disabled:opacity-50', 'disabled:opacity-50']),
    );
  });

  it.each([
    ['default', 'text-sm'],
    ['sm', 'text-[13px]'],
    ['xs', 'text-xs'],
    ['icon', 'text-[13px]'],
    ['icon-xs', 'text-xs'],
  ] as const)('size=%s carries an explicit %s', (size, expected) => {
    // Text size moved out of the cva base into each size. Every size must
    // name one — `icon` renders literal glyph children in places
    // (AllowedUnitsList's arrows), so "inherits ambient" is not acceptable.
    render(<Button size={size}>Go</Button>);
    expect(classesOf('Go')).toContain(expected);
  });

  it.each(['xs', 'icon-xs'] as const)('size=%s shrinks its icon slot', (size) => {
    render(<Button size={size}>Go</Button>);
    const cls = classesOf('Go');
    expect(cls).toContain('[&_svg]:size-3.5');
    expect(cls).not.toContain('[&_svg]:size-4');
  });

  it('a call-site height override still wins — which is why the ratchet exists', () => {
    render(<Button size="sm" className="h-9">Go</Button>);
    expect(heightOf('Go')).toBe('h-9');
  });

  it('a Button with NO size prop renders the compact chrome tier', () => {
    // The system standard, not a per-call-site opt-in: omitting `size` used
    // to render the 40px CTA, which is how dialog footers ended up 40px tall
    // beside 28px content. A CTA now opts in with size="default".
    render(<Button>Go</Button>);
    expect(heightOf('Go')).toBe('h-7');
    expect(classesOf('Go')).toContain('[@media(pointer:coarse)]:h-9');
  });
});

describe('button interaction feel', () => {
  it('ghost shows a fill on hover and a stronger one while pressed, never a border', () => {
    render(<Button variant="ghost">Go</Button>);
    const classes = classesOf('Go');
    // Three levels: nothing at rest, a faint fill on hover, a stronger one pressed / open / on.
    expect(classes).toEqual(
      expect.arrayContaining([
        'hover:bg-foreground/[0.06]',
        'active:bg-foreground/10',
        'aria-pressed:bg-foreground/10',
        'aria-expanded:bg-foreground/10',
        'data-[state=open]:bg-foreground/10',
        'data-[state=on]:bg-foreground/10',
      ]),
    );
    expect(classes).not.toContain('border');
  });

  it('changes colour silently (75 ms)', () => {
    render(<Button>Go</Button>);
    expect(classesOf('Go')).toContain('duration-75');
  });
});
