/** A child label is never stronger than its parent; a heading is one step above the labels. */
import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {SettingsRow} from '@/components/settings/SettingsRow';
import {Label} from './label';
import {CHILD_LABEL, FIELD_LABEL, OPTIONAL_TAG, SECTION_HEADING} from './typography';

const weight = (c: string) => (c.includes('font-semibold') ? 3 : c.includes('font-medium') ? 2 : 1);
const size = (c: string) => Number(/text-\[?(\d+)/.exec(c)?.[1] ?? (c.includes('text-sm') ? 14 : 0)) || 14;

describe('label hierarchy', () => {
  it('orders section heading > field label > child label > optional tag', () => {
    expect(weight(SECTION_HEADING)).toBeGreaterThan(weight(FIELD_LABEL));
    expect(weight(FIELD_LABEL)).toBeGreaterThan(weight(CHILD_LABEL));
    expect(FIELD_LABEL).toContain('text-foreground');
    expect(CHILD_LABEL).toContain('text-muted-foreground');
    expect(OPTIONAL_TAG).toContain('text-muted-foreground');
    expect(size(SECTION_HEADING)).toBeGreaterThanOrEqual(size(FIELD_LABEL));
  });

  it('SettingsRow labels and the Label primitive share the field style', () => {
    render(<><SettingsRow label="Population" htmlFor="a"><input id="a" /></SettingsRow><Label>Name</Label></>);
    for (const el of [screen.getByText('Population'), screen.getByText('Name')]) {
      expect(el.className).toContain('text-foreground');
      expect(el.className).toContain('font-medium');
      expect(el.className).toContain('text-[13px]');
    }
  });
});
