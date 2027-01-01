/**
 * Guard for the single field look (frontend-ux § Forms and fields). jsdom
 * compiles no CSS, so this pins the class contract: every editable primitive
 * paints a resting boundary in the `--input` token on `bg-background`, at
 * both sizes, and no borderless variant exists.
 */
import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {Input} from './input';
import {Select, SelectTrigger, SelectValue} from './select';
import {Textarea} from './textarea';

const REST = ['border', 'border-input', 'bg-background', 'rounded-lg', 'placeholder:text-placeholder'];
const INTERACTION = [
  'hover:border-muted-foreground',
  'focus-visible:ring-2',
  'focus-visible:ring-ring',
  'aria-[invalid=true]:border-destructive',
  'disabled:bg-muted',
];
const TRANSPARENT = ['border-transparent', 'bg-transparent', 'shadow-none', 'border-0', 'border-none'];
const classesOf = (el: HTMLElement) => el.className.split(/\s+/).filter(Boolean);

const renderTrigger = (size?: 'default' | 'sm') =>
  render(
    <Select>
      <SelectTrigger size={size} aria-label="Mode">
        <SelectValue />
      </SelectTrigger>
    </Select>,
  );

const cases: Array<[string, 'default' | 'sm', () => HTMLElement]> = [];
for (const size of ['default', 'sm'] as const) {
  cases.push([`Input ${size}`, size, () => {
    render(<Input size={size} aria-label="Name" />);
    return screen.getByRole('textbox');
  }]);
  cases.push([`Textarea ${size}`, size, () => {
    render(<Textarea size={size} aria-label="Notes" />);
    return screen.getByRole('textbox');
  }]);
  cases.push([`SelectTrigger ${size}`, size, () => {
    renderTrigger(size);
    return screen.getByRole('combobox');
  }]);
}

describe.each(cases)('%s', (_label, _size, mount) => {
  it('has a resting boundary, hover, focus, invalid and disabled states', () => {
    const classes = classesOf(mount());
    expect(classes).toEqual(expect.arrayContaining([...REST, ...INTERACTION]));
  });
  it('never paints a transparent boundary', () => {
    const classes = classesOf(mount());
    for (const c of TRANSPARENT) expect(classes).not.toContain(c);
  });
});

describe('size axis', () => {
  it('Input: default is h-10, sm is the compact h-8 at 13px', () => {
    render(<Input aria-label="A" />);
    render(<Input size="sm" aria-label="B" />);
    const [a, b] = screen.getAllByRole('textbox').map(classesOf);
    expect(a).toContain('h-10');
    expect(b).toEqual(expect.arrayContaining(['h-8', 'px-2.5', 'text-[13px]', 'md:text-[13px]']));
    expect(b).not.toContain('h-10');
  });
  const COMPACT = 'h-7 min-h-8 py-1 text-[13px]';
  it.each((['default', 'sm'] as const).flatMap((size) => [
    ['Input', size, 'min-h-11', <Input key="i" size={size} className={COMPACT} aria-label="A" />] as const,
    // By its padding: a height would undo the one a taller field asks for.
    ['Textarea', size, 'py-2.5', <Textarea key="t" size={size} className={COMPACT} aria-label="A" />] as const,
    ['SelectTrigger', size, 'min-h-11', <Select key="s"><SelectTrigger size={size} className={COMPACT} aria-label="A" /></Select>] as const,
  ]))('%s %s: on touch 44px high at 16px, whatever the caller asks (an iPhone zooms the page to a smaller box)', (_, _size, high, field) => {
    render(field);
    expect(classesOf(screen.getByLabelText('A'))).toEqual(
      expect.arrayContaining([`[@media(pointer:coarse)]:${high}`, '[@media(pointer:coarse)]:text-base']),
    );
  });
  it('SelectTrigger: sm is h-8 at 13px', () => {
    renderTrigger('sm');
    expect(classesOf(screen.getByRole('combobox'))).toEqual(expect.arrayContaining(['h-8', 'px-2.5', 'text-[13px]']));
  });
  it('no `variant` prop remains: a quiet variant cannot be requested', () => {
    // @ts-expect-error `variant` was retired with the borderless controls
    render(<Input variant="quiet" aria-label="Q" />);
    expect(classesOf(screen.getByRole('textbox'))).toContain('border-input');
  });
});

describe('Textarea grows with its content', () => {
  it('auto-sizes, scrolls past a cap and keeps a grip to set the height by hand', () => {
    render(<Textarea aria-label="Notes" />);
    expect(classesOf(screen.getByRole('textbox'))).toEqual(
      expect.arrayContaining(['field-sizing-content', 'max-h-[24rem]', 'overflow-y-auto', 'resize-y']),
    );
    expect(classesOf(screen.getByRole('textbox'))).not.toContain('supports-[field-sizing:content]:resize-none');
  });
  it('grip={false} hides the grip only where field-sizing is supported', () => {
    render(<Textarea grip={false} aria-label="Notes" />);
    expect(classesOf(screen.getByRole('textbox'))).toEqual(
      expect.arrayContaining(['resize-y', 'supports-[field-sizing:content]:resize-none']),
    );
  });
  it('minimum height is one row (h-8) for sm and two for default', () => {
    render(<Textarea aria-label="A" />);
    render(<Textarea size="sm" aria-label="B" />);
    const [a, b] = screen.getAllByRole('textbox').map(classesOf);
    expect(a).toContain('min-h-[3.625rem]');
    expect(b).toContain('min-h-8');
  });
});
