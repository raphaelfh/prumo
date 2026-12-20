import {describe, expect, it} from 'vitest';

import {liveReports, reversedReports, studyOfArticle} from '@/lib/studies';
import type {StudyRead, StudyReportRead} from '@/services/studiesService';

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
