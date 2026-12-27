import {expect, it} from 'vitest';

import {getSectionViews, hasWideViews} from '@/components/layout/sectionViews';

it('the wide fold does not depend on the number of views', () => {
  expect(getSectionViews('screening')).toHaveLength(getSectionViews('extraction').length);
  expect(hasWideViews('screening')).toBe(true);
  for (const section of ['extraction', 'quality', 'prisma', 'search', 'articles']) expect(hasWideViews(section)).toBe(false);
});
