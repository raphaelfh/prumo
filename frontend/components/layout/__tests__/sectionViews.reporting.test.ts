import {describe, expect, it} from 'vitest';

import {defaultSectionView, getSectionViews, sectionDescriptionKey} from '@/components/layout/sectionViews';
import {sidebarItems} from '@/components/layout/sidebarConfig';

describe('Reporting section registry', () => {
  it('registers Counts as the default subview under reportingTab', () => {
    const views = getSectionViews('prisma');
    expect(views.length).toBeGreaterThan(0);
    expect(views.every((v) => v.urlParam === 'reportingTab')).toBe(true);
    expect(defaultSectionView(views).value).toBe('counts');
  });

  it('puts the supplement after the text it goes with', () => {
    expect(getSectionViews('prisma').map(({label}) => label)).toEqual([
      'Counts', 'Diagram', 'Methods', 'Search report', 'Audit log',
    ]);
  });

  it('describes the section in the breadcrumb', () => {
    expect(sectionDescriptionKey.prisma).toBe('sectionDescriptionReporting');
  });

  it('relabels the prisma sidebar item Reporting and keeps its id and shortcut', () => {
    const item = sidebarItems.find((i) => i.id === 'prisma');
    expect(item?.label).toBe('Reporting');
    expect(item?.shortcut).toBe('R');
  });
});
