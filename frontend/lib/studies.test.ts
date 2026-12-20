import {describe, expect, it} from 'vitest';

import {
  identityOfArticle,
  flagsOfArticle,
  identityOfReport,
  linkedStudyLabels,
  primaryOf,
  liveReports,
  reversedReports,
  searchReports,
  studyOfArticle,
} from '@/lib/studies';
import type {StudyRead, StudyReportRead} from '@/services/studiesService';
import type {Article} from '@/types/article';

const report = (articleId: string, over: Partial<StudyReportRead> = {}): StudyReportRead => ({
  article_id: articleId,
  title: `Report ${articleId}`,
  doi: null,
  pmid: null,
  publication_year: null,
  journal_title: null,
  role: 'secondary',
  justification: 'Same trial',
  created_by: 'u1',
  created_by_name: 'Ada',
  created_at: '2026-03-12T10:00:00Z',
  removed_at: null,
  removed_by: null,
  removed_by_name: null,
  ...over,
});

const study = (id: string, reports: StudyReportRead[]): StudyRead => ({
  id,
  label: `Study ${id}`,
  created_by: 'u1',
  created_by_name: 'Ada',
  created_at: '2026-03-12T10:00:00Z',
  hidden_reports: 0,
  reports,
});

describe('studies helpers', () => {
  it('splits a study into live and reversed links', () => {
    const s = study('s1', [report('a'), report('b', {removed_at: '2026-03-13T00:00:00Z', removed_by: 'u1'})]);
    expect(liveReports(s).map((r) => r.article_id)).toEqual(['a']);
    expect(reversedReports(s).map((r) => r.article_id)).toEqual(['b']);
  });

  it('finds the study the article is linked to now', () => {
    const studies = [study('s1', [report('a')]), study('s2', [report('b')])];
    expect(studyOfArticle(studies, 'b')).toEqual({study: studies[1], live: true});
  });

  it('falls back to the study the article was reversed from', () => {
    const studies = [study('s1', [report('a', {removed_at: '2026-03-13T00:00:00Z', removed_by: 'u1'})])];
    expect(studyOfArticle(studies, 'a')).toEqual({study: studies[0], live: false});
  });

  it('is null for an article no study ever held', () => {
    expect(studyOfArticle([study('s1', [report('a')])], 'z')).toBeNull();
  });

  it('prefers the live study over an older reversed one', () => {
    const old = study('s1', [report('a', {removed_at: '2026-03-13T00:00:00Z', removed_by: 'u1'})]);
    const current = study('s2', [report('a')]);
    expect(studyOfArticle([old, current], 'a')?.study.id).toBe('s2');
  });
});

const article = (id: string, over: Partial<Article> = {}): Article =>
  ({
    id,
    title: `Title ${id}`,
    doi: null,
    pmid: null,
    authors: null,
    journal_title: null,
    publication_year: null,
    ...over,
  }) as Article;

describe('searchReports', () => {
  const library = [
    article('a', {title: 'Deep learning for sepsis', doi: '10.1/abc', authors: ['Smith J']}),
    article('b', {title: 'Sepsis protocol', pmid: '123456'}),
    article('c', {title: 'Unrelated'}),
  ];

  it('matches title, author, DOI and PMID case-insensitively', () => {
    expect(searchReports(library, 'SEPSIS', new Set()).map((a) => a.id)).toEqual(['a', 'b']);
    expect(searchReports(library, 'smith', new Set()).map((a) => a.id)).toEqual(['a']);
    expect(searchReports(library, '10.1/ABC', new Set()).map((a) => a.id)).toEqual(['a']);
    expect(searchReports(library, '123456', new Set()).map((a) => a.id)).toEqual(['b']);
  });

  it('leaves out excluded ids and returns nothing for a blank query', () => {
    expect(searchReports(library, 'sepsis', new Set(['a'])).map((a) => a.id)).toEqual(['b']);
    expect(searchReports(library, '   ', new Set())).toEqual([]);
  });

  it('caps the list after the exclusions', () => {
    const many = Array.from({length: 80}, (_, i) => article(`x${i}`, {title: 'Same title'}));
    expect(searchReports(many, 'same', new Set())).toHaveLength(50);
    expect(searchReports(many, 'same', new Set(['x0']))).toHaveLength(50);
  });
});

describe('linkedStudyLabels', () => {
  it('maps each live-linked article to the label of its study, reversed links excluded', () => {
    const studies = [
      study('s1', [report('a'), report('b', {removed_at: '2026-03-13T00:00:00Z', removed_by: 'u1'})]),
      study('s2', [report('c')]),
    ];
    expect([...linkedStudyLabels(studies)]).toEqual([
      ['a', 'Study s1'],
      ['c', 'Study s2'],
    ]);
  });
});

describe('report identities', () => {
  it('reads an article', () => {
    expect(
      identityOfArticle(article('a', {title: 'T', authors: ['A', 'B'], publication_year: 2020, doi: 'd', pmid: 'p'})),
    ).toEqual({id: 'a', title: 'T', authors: ['A', 'B'], year: 2020, doi: 'd', pmid: 'p'});
    expect(identityOfArticle(article('a')).authors).toEqual([]);
  });

  it('reads a study report, whose authors are unknown (null, not none)', () => {
    expect(identityOfReport(report('a', {title: 'T', publication_year: 2021, doi: 'd', pmid: 'p'}))).toEqual({
      id: 'a',
      title: 'T',
      authors: null,
      year: 2021,
      doi: 'd',
      pmid: 'p',
    });
  });
});

describe('primaryOf', () => {
  it('finds the live primary of a study, ignoring a reversed one', () => {
    const s = study('s1', [
      report('a', {role: 'primary', removed_at: '2026-03-13T00:00:00Z', removed_by: 'u1'}),
      report('b', {role: 'primary'}),
    ]);
    expect(primaryOf(s)?.article_id).toBe('b');
    expect(primaryOf(study('s2', [report('c')]))).toBeUndefined();
  });
});

describe('flagsOfArticle', () => {
  const flag = (id: string, a: string, b: string) => ({id, article_a: a, article_b: b}) as never;
  it('keeps the flags that name the article on either side', () => {
    const flags = [flag('1', 'a', 'b'), flag('2', 'c', 'a'), flag('3', 'c', 'd')];
    expect(flagsOfArticle(flags, 'a').map((f: {id: string}) => f.id)).toEqual(['1', '2']);
  });
});
