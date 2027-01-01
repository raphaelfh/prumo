/** Shared render and server for the suites of the lists. */
import {QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import {http} from 'msw';
import type {ReactNode} from 'react';
import {MemoryRouter, useLocation, useNavigate, useSearchParams} from 'react-router';

import {ok, RECORDS_URL} from '@/components/screening/__tests__/screening.fixtures';
import {ProjectProvider} from '@/contexts/ProjectContext';
import {AppQueryClient, queryDefaultOptions} from '@/lib/query-client';
import type {ScreeningRecordRow, ScreeningRecordsRead} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

/** The records each phase serves; a test may reassign them. */
export function serveLists(titleAbstract: ScreeningRecordRow[], fullText: ScreeningRecordRow[] = []) {
  const reads: string[] = [];
  server.use(
    http.get(RECORDS_URL, ({request}) => {
      const phase = new URL(request.url).searchParams.get('phase') as ScreeningRecordsRead['phase'];
      reads.push(phase ?? 'none');
      return ok({
        exclusion_reasons: [],
        inclusion_criteria: [],
        phase,
        removed_duplicate_ids: [],
        reviewer_count: 2,
        rows: phase === 'full_text' ? fullText : titleAbstract,
      });
    }),
  );
  return reads;
}

function Location() {
  return <output data-testid="location">{useLocation().search}</output>;
}

export const address = () => new URLSearchParams(screen.getByTestId('location').textContent ?? '');

/** The list, or a stand-in for the record screen once the address names a record. */
function Router({list}: {list: ReactNode}) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  if (!params.get('article')) return <>{list}</>;
  return (
    <button type="button" onClick={() => void navigate(-1)}>
      Back to the list
    </button>
  );
}

export function renderList(list: ReactNode, view: 'title_abstract' | 'full_text' | 'second_look', rest = view === 'second_look' ? '' : '&show=all') {
  const client = new AppQueryClient({defaultOptions: queryDefaultOptions});
  const rendered = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/projects/p1?tab=screening&screeningTab=${view}${rest}`]}>
      <ProjectProvider>
        <Router list={list} />
        <Location />
      </ProjectProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {...rendered, client};
}

/** A window of this width: every width media query follows it, and tells its listeners. */
export function windowWidth(initial: number) {
  let width = initial;
  const listeners = new Set<() => void>();
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query);
    const min = /min-width:\s*(\d+)px/.exec(query);
    return {
      get matches() {
        if (query.includes('pointer') && !max) return false;
        if (max) return width <= Number(max[1]);
        return min ? width >= Number(min[1]) : false;
      },
      media: query,
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    };
  }) as unknown as typeof window.matchMedia;
  return {
    set(next: number) {
      width = next;
      listeners.forEach((listener) => listener());
    },
    restore() {
      window.matchMedia = original;
    },
  };
}

const originalScrollTo = HTMLElement.prototype.scrollTo;

/** jsdom has no layout: the scroller gets a height, and `scrollTo` moves it. */
export function fakeScrolling() {
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {configurable: true, get: () => 1_000_000});
  HTMLElement.prototype.scrollTo = function scrollTo(this: HTMLElement, options?: ScrollToOptions | number) {
    const top = typeof options === 'object' ? (options.top ?? 0) : 0;
    Object.defineProperty(this, 'scrollTop', {configurable: true, value: top});
    // A browser fires `scroll` after the write, never inside it.
    setTimeout(() => this.dispatchEvent(new Event('scroll')), 0);
  } as typeof HTMLElement.prototype.scrollTo;
  return () => {
    HTMLElement.prototype.scrollTo = originalScrollTo;
    delete (HTMLElement.prototype as {scrollHeight?: number}).scrollHeight;
  };
}
