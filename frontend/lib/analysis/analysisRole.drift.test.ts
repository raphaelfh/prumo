import {describe, expect, it} from 'vitest';

import type {components} from '@/types/api/schema';
import type {AnalysisRole} from '@/types/extraction';

type SchemaRole = NonNullable<components['schemas']['TemplateFieldRead']['analysis_role']>;
type Equals<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

// Compile-time drift guard: the hand-kept union must equal the generated one.
const rolesMatch: Equals<AnalysisRole, SchemaRole> = true;

describe('AnalysisRole drift guard', () => {
  it('matches the generated schema union', () => {
    expect(rolesMatch).toBe(true);
  });
});
