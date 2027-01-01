import {describe, expect, it} from 'vitest';
import {sidebarItems} from '@/components/layout/sidebarConfig';
import {resolveProjectSection} from '@/lib/projectSection';

const params = (query: string) => new URLSearchParams(query);

describe('resolveProjectSection', () => {
  it.each(sidebarItems.map((item) => item.id))('accepts every sidebar id: %s', (id) => {
    expect(resolveProjectSection(params(`tab=${id}`))).toBe(id);
  });

  it('Search is no section any more', () => {
    expect(resolveProjectSection(params('tab=search'))).toBe('overview');
  });

  it('falls back to the Overview when there is no tab', () => {
    expect(resolveProjectSection(params(''))).toBe('overview');
    expect(resolveProjectSection(params('section=eligibility'))).toBe('overview');
  });

  it.each(['bogus', '', 'Protocol', 'constructor', '__proto__', 'toString'])(
    'rejects unknown, empty, cased and prototype keys: %j',
    (tab) => {
      expect(resolveProjectSection(params(`tab=${encodeURIComponent(tab)}`))).toBe('overview');
    },
  );

  it('reads only the first tab value and ignores other params', () => {
    expect(resolveProjectSection(params('tab=extraction&tab=quality&extractionTab=dashboard'))).toBe('extraction');
  });
});
