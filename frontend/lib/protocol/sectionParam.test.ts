import {describe, expect, it} from 'vitest';

import {PARAM_OF_SECTION, sectionOfParam} from '@/lib/protocol/sectionParam';

describe('sectionOfParam', () => {
  it.each([
    ['overview', 'question'],
    ['details', 'question'],
    ['question', 'eligibility'],
    ['eligibility', 'eligibility'],
    ['searches', 'searches'],
    ['methods', 'methods'],
    ['timeline', 'registration'],
    ['admin', 'registration'],
    ['registration', 'registration'],
  ])('%s is the %s section', (param, section) => {
    expect(sectionOfParam(param)).toBe(section);
  });

  it.each([[null], [''], ['nope'], ['constructor'], ['__proto__']])('%s scrolls nowhere', (param) => {
    expect(sectionOfParam(param)).toBeNull();
  });

  it('writes names that read back as the same section, and never "question"', () => {
    for (const [section, param] of Object.entries(PARAM_OF_SECTION)) {
      expect(sectionOfParam(param)).toBe(section);
      expect(param).not.toBe('question');
    }
  });
});
