/** The numbers on Screening's header views, over the records reads the screens share. */
import {renderHook, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {useScreeningCounts} from '@/hooks/screening/useScreeningCounts';
import {createQueryWrapper} from '@/test/helpers/queryClientWrapper';
import {server} from '@/test/mocks/server';

const REVIEWER = {can_manage: false, can_review: true, can_arbitrate: false};
const VIEWER = {can_manage: false, can_review: false, can_arbitrate: false};
const row = (status: string, over: object = {}) => ({
  status,
  held_as_duplicate: false,
  selected_elsewhere: false,
  ...over,
});

const served = {
  config: {} as object,
  rows: {} as Record<string, object[]>,
  asked: [] as string[],
};

beforeEach(() => {
  served.config = {...REVIEWER, reviewer_count: 2, full_text_reviewer_count: 1};
  served.rows = {title_abstract: [], full_text: []};
  served.asked = [];
  server.use(
    http.get('*/api/v1/projects/p1/screening/config', () => {
      served.asked.push('config');
      return HttpResponse.json({ok: true, data: served.config});
    }),
    http.get('*/api/v1/projects/p1/screening/records', ({request}) => {
      const phase = new URL(request.url).searchParams.get('phase')!;
      served.asked.push(phase);
      return HttpResponse.json({ok: true, data: {phase, rows: served.rows[phase]}});
    }),
  );
});

const render = (enabled = true) => {
  const {wrapper, queryClient} = createQueryWrapper();
  return {...renderHook(() => useScreeningCounts('p1', enabled), {wrapper}), queryClient};
};
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));
const NONE = {title_abstract: 0, full_text: 0, second_look: 0};

describe('useScreeningCounts', () => {
  it('counts leave out held copies and records selected elsewhere', async () => {
    served.rows = {
      title_abstract: [
        row('to_screen'),
        row('to_screen'),
        row('to_screen', {held_as_duplicate: true}),
        row('to_screen', {selected_elsewhere: true}),
        row('waiting'),
        row('included'),
      ],
      full_text: [row('to_screen'), row('to_screen', {selected_elsewhere: true})],
    };
    const {result} = render();
    await waitFor(() => expect(result.current).toEqual({title_abstract: 2, full_text: 1, second_look: 0}));
  });

  it('Second look counts my differences of both phases', async () => {
    served.rows = {title_abstract: [row('conflict'), row('in_review')], full_text: [row('conflict'), row('conflict')]};
    const {result} = render();
    await waitFor(() => expect(result.current.second_look).toBe(3));
  });

  it.each([
    ['no full-text step', {reviewer_count: 2, full_text_reviewer_count: null}],
    ['no choice yet', {reviewer_count: null, full_text_reviewer_count: null}],
  ])('no full-text read with %s', async (_name, choice) => {
    served.config = {...REVIEWER, ...choice};
    served.rows.title_abstract = [row('to_screen')];
    const {result} = render();
    await waitFor(() => expect(result.current).toEqual({...NONE, title_abstract: 1}));
    await settle();
    expect(served.asked).toEqual(['config', 'title_abstract']);
  });

  it('who decides says whether there is a full-text step, not the older counts', async () => {
    served.config = {...REVIEWER, reviewer_count: 1, full_text_reviewer_count: null, full_text_decides: 'one_person'};
    served.rows.full_text = [row('to_screen')];
    const {result} = render();
    await waitFor(() => expect(result.current).toEqual({...NONE, full_text: 1}));
  });

  it('a viewer has no counts, and nothing is read for them', async () => {
    served.config = {...VIEWER, reviewer_count: 2, full_text_reviewer_count: 1};
    const {result, queryClient} = render();
    await waitFor(() => expect(served.asked).toEqual(['config']));
    // The list a viewer has open shares the read.
    queryClient.setQueryData(['screening', 'project', 'p1', 'records', 'title_abstract'], {rows: [row('to_screen')]});
    await settle();
    expect(result.current).toEqual(NONE);
    expect(served.asked).toEqual(['config']);
  });

  it('asks nothing outside Screening', async () => {
    const {result} = render(false);
    await settle();
    expect(result.current).toEqual(NONE);
    expect(served.asked).toEqual([]);
  });
});
