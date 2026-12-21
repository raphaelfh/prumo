import {describe, expect, it} from 'vitest';

import {reportingKeys} from '@/lib/query-keys/reporting';

describe('reportingKeys', () => {
  it('nests audit pages under the project and distinguishes pages', () => {
    expect(reportingKeys.audit('p1', 0)).toEqual([...reportingKeys.project('p1'), 'audit', 0]);
    expect(reportingKeys.audit('p1', 1)).not.toEqual(reportingKeys.audit('p1', 0));
    expect(reportingKeys.audit('p2', 0)).not.toEqual(reportingKeys.audit('p1', 0));
  });
});
