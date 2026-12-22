/** A heading is one step above the field labels. */
import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {SettingsRow} from '@/components/settings/SettingsRow';
import {Label} from './label';
import {FIELD_LABEL, SECTION_HEADING} from './typography';

const weight = (c: string) => (c.includes('font-semibold') ? 3 : c.includes('font-medium') ? 2 : 1);
const size = (c: string) => Number(/text-\[?(\d+)/.exec(c)?.[1] ?? (c.includes('text-sm') ? 14 : 0)) || 14;

describe('label hierarchy', () => {
  it('orders section heading > field label', () => {
    expect(weight(SECTION_HEADING)).toBeGreaterThan(weight(FIELD_LABEL));
    expect(FIELD_LABEL).toContain('text-foreground');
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
