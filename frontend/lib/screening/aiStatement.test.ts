import {describe, expect, it} from 'vitest';

import {buildAiUseStatement} from '@/lib/screening/aiStatement';
import type {CalibrationKeyRead} from '@/services/screeningService';

const KEY: CalibrationKeyRead = {
  engine: {provider: 'openai', model: 'gpt-4o-mini'},
  prompt: {name: 'screening_title_abstract', version: 'v1', protocol_revision: 2},
  first_run_at: '2026-12-01T10:00:00Z',
  last_run_at: '2026-12-03T10:00:00Z',
  tp: 4,
  fn: 1,
  fp: 2,
  tn: 3,
  human_positive: 5,
  recall: {value: 0.8, low: 0.376, high: 0.964, n: 5},
  specificity: {value: 0.6, low: 0.231, high: 0.882, n: 5},
  no_abstract: 0,
  failed: 0,
  not_run: 0,
  disagreements: null,
  disagreements_withheld: null,
};

/** What a project member who is not a manager receives: provenance only. */
const MEMBER_KEY: CalibrationKeyRead = {
  ...KEY,
  tp: null,
  fn: null,
  fp: null,
  tn: null,
  human_positive: null,
  recall: null,
  specificity: null,
  no_abstract: null,
  failed: null,
  not_run: null,
  disagreements_withheld: null,
};

const base = {reviewerCount: 2, aiVisibleSince: null, prefixSize: 10};

describe('buildAiUseStatement', () => {
  it('is null when nothing was run', () => {
    expect(buildAiUseStatement({...base, keys: []})).toBeNull();
  });

  it('names engine, prompt, dates, reviewers, conflict handling and the calibration figures', () => {
    const text = buildAiUseStatement({...base, keys: [KEY]}) ?? '';
    expect(text).toContain('2 human reviewers per record');
    expect(text).toContain('gpt-4o-mini, openai');
    expect(text).toContain('prompt "screening_title_abstract", version v1, protocol revision 2');
    expect(text).toContain('between 2026-12-01 and 2026-12-03');
    expect(text).toContain('were not shown to reviewers');
    expect(text).toContain('settled by the reviewers or another team member');
    expect(text).toContain('blind sample of 10 records');
    expect(text).toContain('recall was 80.0% (95% interval 37.6% to 96.4%; 5 human includes)');
    expect(text).toContain('specificity was 60.0% (95% interval 23.1% to 88.2%)');
  });

  it('picks the purpose from when the suggestions were first shown, not from a flag', () => {
    const text = buildAiUseStatement({...base, aiVisibleSince: '2026-12-05T09:00:00Z', keys: [KEY]}) ?? '';
    expect(text).toContain('hidden from reviewers until 2026-12-05');
    expect(text).toContain('shown from then on, as a proposal only');
    expect(text).not.toContain('were not shown to reviewers');
  });

  it('says one reviewer and omits arbitration for a single reviewer', () => {
    const text = buildAiUseStatement({...base, reviewerCount: 1, keys: [KEY]}) ?? '';
    expect(text).toContain('one human reviewer per record');
    expect(text).not.toContain('Disagreements');
  });

  it('says "1 human include" in the singular', () => {
    const one = {...KEY, human_positive: 1, recall: {value: 1, low: 0.2, high: 1, n: 1}};
    expect(buildAiUseStatement({...base, keys: [one]})).toContain('1 human include)');
  });

  it('omits the reviewer sentence while the reviewer count is unknown', () => {
    const text = buildAiUseStatement({...base, reviewerCount: null, keys: [KEY]}) ?? '';
    expect(text).not.toContain('human reviewer');
  });

  it('states when a manager has no blind sample for a configuration', () => {
    const text = buildAiUseStatement({...base, keys: [{...KEY, recall: null, specificity: null, human_positive: 0}]}) ?? '';
    expect(text).toContain('No blind sample was available');
  });

  it('gives a non-manager provenance and purpose only, and never claims there was no blind sample', () => {
    const text = buildAiUseStatement({...base, keys: [MEMBER_KEY]}) ?? '';
    expect(text).toContain('gpt-4o-mini, openai');
    expect(text).toContain('were not shown to reviewers');
    expect(text).not.toMatch(/blind sample|recall|specificity/i);
  });

  it('collapses a single-day run to one date and lists the newest configuration first', () => {
    const newer = {...KEY, prompt: {...KEY.prompt, version: 'v2'}, first_run_at: '2026-12-10T00:00:00Z', last_run_at: '2026-12-10T08:00:00Z'};
    const text = buildAiUseStatement({...base, keys: [KEY, newer]}) ?? '';
    expect(text.indexOf('version v2')).toBeLessThan(text.indexOf('version v1'));
    expect(text).toContain('on 2026-12-10');
  });
});
