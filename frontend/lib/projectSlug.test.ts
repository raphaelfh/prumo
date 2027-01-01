import {describe, expect, it} from 'vitest';

import {projectFileName, projectSlug} from './projectSlug';

describe('projectSlug', () => {
  it.each([
    ['My Project / 2026', 'my-project-2026'],
    ['Revisão sistemática: predição', 'revisao-sistematica-predicao'],
    ['系统评价', ''],
    ['', ''],
  ])('%s', (name, slug) => expect(projectSlug(name)).toBe(slug));

  it('ends a long title at a word', () => {
    const slug = projectSlug('Prediction models for sepsis in adults admitted to intensive care units: a systematic review');
    expect(slug).toBe('prediction-models-for-sepsis-in-adults-admitted-to');
  });
});

describe('projectFileName', () => {
  it('puts the project in front, when its name leaves something', () => {
    expect(projectFileName('My Project', 'audit-log.csv')).toBe('my-project-audit-log.csv');
    expect(projectFileName('系统评价', 'audit-log.csv')).toBe('audit-log.csv');
    expect(projectFileName(undefined, 'audit-log.csv')).toBe('audit-log.csv');
  });
});
