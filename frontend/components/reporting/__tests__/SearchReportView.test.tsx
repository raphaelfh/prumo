import {focusManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation} from 'react-router';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

import {t} from '@/lib/copy';
import {formatLocalDate} from '@/lib/format-date';
import {screeningKeys} from '@/lib/query-keys/screening';
import {reportAsMarkdown, reportAsText} from '@/lib/reporting/reportText';
import {buildSearchReport} from '@/lib/reporting/searchReport';
import type {SearchReportRead} from '@/services/reportingService';
import {FULL_REPORT, pubmedRun, reportRead, reportRun} from '@/test/helpers/searchReport';
import {server} from '@/test/mocks/server';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn().mockResolvedValue({data: {session: {access_token: 't'}}})}},
}));
const toastError = vi.hoisted(() => vi.fn());
vi.mock('sonner', () => ({toast: {error: toastError}}));

import {SearchReportView} from '@/components/reporting/SearchReportView';

const URL_ = '*/api/v1/projects/:projectId/reporting/search';
const NOTE = buildSearchReport(FULL_REPORT).note;
const answer = (data: SearchReportRead) => HttpResponse.json({ok: true, data});
const serve = (data: SearchReportRead) => server.use(http.get(URL_, () => answer(data)));

/** The next reads wait until `release`. */
function serveLater(data: SearchReportRead) {
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  server.use(http.get(URL_, async () => {
    await gate;
    return answer(data);
  }));
  return () => release();
}

const Where = () => <output data-testid="where">{useLocation().search}</output>;

/** The app's own defaults: nothing is read again on focus unless a query asks for it. */
const newClient = () =>
  new QueryClient({defaultOptions: {queries: {staleTime: 5 * 60 * 1000, refetchOnWindowFocus: false, retry: false}}});

function show(client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SearchReportView projectId="p1" />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const comeBack = () =>
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });

const row = (name: RegExp) => screen.findByRole('button', {name});
const copyButton = () => screen.queryByRole('button', {name: 'Copy'});

beforeEach(() => {
  toastError.mockReset();
  serve(FULL_REPORT);
});
afterEach(() => {
  focusManager.setFocused(undefined);
  vi.restoreAllMocks();
});

describe('SearchReportView states', () => {
  it('says that it loads, then shows the report', async () => {
    show();
    expect(screen.getByRole('status', {name: 'Loading the search report'})).toHaveAttribute('aria-busy', 'true');
    expect(copyButton()).toBeNull();
    expect(await screen.findByRole('heading', {name: 'Search report'})).toBeInTheDocument();
    expect(screen.getByText(FULL_REPORT.title)).toBeInTheDocument();
    expect(screen.getByText(/^Generated from prumo on .*; figures as of that date\.$/)).toBeInTheDocument();
  });

  it('a failed read has Try again, and no Copy', async () => {
    server.use(http.get(URL_, () => HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 500})));
    show();
    const retry = await screen.findByRole('button', {name: t('patterns', 'errorTryAgain')});
    expect(screen.getByText('Could not load the search report')).toBeInTheDocument();
    expect(copyButton()).toBeNull();
    serve(FULL_REPORT);
    await userEvent.setup().click(retry);
    expect(await screen.findByRole('heading', {name: 'Search report'})).toBeInTheDocument();
  });

  it('no search and nothing identified: the way to Sources, and no Copy', async () => {
    serve(reportRead({databases: ['Scopus']}));
    show();
    expect(await screen.findByText('No search yet')).toBeInTheDocument();
    expect(copyButton()).toBeNull();
    await userEvent.setup().click(screen.getByRole('link', {name: 'Open Sources'}));
    expect(screen.getByTestId('where')).toHaveTextContent('?tab=articles&articlesTab=sources');
  });

  it('an answer kept from before is neither read nor copied', async () => {
    const client = newClient();
    client.setQueryData(screeningKeys.searchReport('p1'), {...FULL_REPORT, title: 'Old title'});
    const release = serveLater(FULL_REPORT);
    show(client);
    expect(screen.getByRole('status', {name: 'Loading the search report'})).toBeInTheDocument();
    expect(screen.queryByText('Old title')).toBeNull();
    expect(copyButton()).toBeNull();
    release();
    expect(await screen.findByText(FULL_REPORT.title)).toBeInTheDocument();
    expect(screen.queryByText('Old title')).toBeNull();
  });

  it('a failed read on focus takes the old report and its Copy away; Try again brings the new one', async () => {
    show();
    expect(await screen.findByText(FULL_REPORT.title)).toBeInTheDocument();
    server.use(http.get(URL_, () => HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 403})));
    comeBack();
    expect(await screen.findByText('Could not load the search report')).toBeInTheDocument();
    expect(screen.queryByText(FULL_REPORT.title)).toBeNull();
    expect(copyButton()).toBeNull();
    serve({...FULL_REPORT, title: 'New title'});
    await userEvent.setup().click(screen.getByRole('button', {name: t('patterns', 'errorTryAgain')}));
    expect(await screen.findByText('New title')).toBeInTheDocument();
  });
});

describe('SearchReportView rows', () => {
  it('starts closed: no query, no note, only summaries', async () => {
    show();
    await row(/^PubMed/);
    for (const button of screen.getAllByRole('button').filter((one) => one.hasAttribute('aria-expanded') && !one.hasAttribute('aria-haspopup'))) {
      expect(button).toHaveAttribute('aria-expanded', 'false');
    }
    expect(screen.queryByText(NOTE)).toBeNull();
    expect(screen.queryByText('exp asthma/')).toBeNull();
    expect(await row(/^PubMed.*512 identified · last searched Mar 1, 2026/)).toBeInTheDocument();
    expect(screen.getByText('Records identified: 877.')).toBeInTheDocument();
  });

  it('a source opens by keyboard; one search stands open in it, several are rows', async () => {
    const user = userEvent.setup();
    show();
    const pubmed = await row(/^PubMed/);
    pubmed.focus();
    await user.keyboard('{Enter}');
    expect(pubmed).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(/wheez/)).toBeInTheDocument();

    await user.click(await row(/^Embase/));
    expect(screen.queryByText('exp asthma/')).toBeNull();
    await user.click(await row(/^Mar 1, 2026.*812 found/));
    expect(screen.getByText('exp asthma/')).toBeInTheDocument();
    expect(await row(/^Jun 1, 2026.*0 found/)).toHaveAttribute('aria-expanded', 'false');
  });

  it('the note stands once with two sources open, and goes with the last', async () => {
    const user = userEvent.setup();
    show();
    await user.click(await row(/^PubMed/));
    await user.click(await row(/^Embase/));
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    await user.click(await row(/^PubMed/));
    expect(screen.getAllByText(NOTE)).toHaveLength(1);
    await user.click(await row(/^Embase/));
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it('a closed row says that an import inside is not complete', async () => {
    const user = userEvent.setup();
    serve(reportRead({searches: [reportRun(), reportRun({id: 's2', searched_on: '2026-06-01', unfinished: true}), pubmedRun({id: 's3'})]}));
    show();
    const embase = await row(/^Embase.*The import is not complete\./);
    expect(await row(/^PubMed/)).not.toHaveAccessibleName(/not complete/);
    await user.click(embase);
    expect(await row(/^Jun 1, 2026.*The import is not complete\./)).toBeInTheDocument();
    expect(await row(/^Mar 1, 2026/)).not.toHaveAccessibleName(/not complete/);
  });

  it("a person's text is text, never HTML", async () => {
    const query_text = '<img src=x onerror="alert(1)">';
    serve(reportRead({searches: [pubmedRun({query_text})]}));
    const {container} = show();
    await userEvent.setup().click(await row(/^PubMed/));
    expect(screen.getByText(query_text)).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });
});

describe('SearchReportView copy', () => {
  const head = () => ({title: FULL_REPORT.title, date: formatLocalDate(new Date().toISOString())});

  it.each([
    ['Copy as text', reportAsText],
    ['Copy as Markdown', reportAsMarkdown],
  ])('%s writes the whole report, closed rows included', async (item, draw) => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('heading', {name: 'Search report'});
    await user.click(screen.getByRole('button', {name: 'Copy'}));
    await user.click(await screen.findByRole('menuitem', {name: item}));
    expect(await screen.findByRole('button', {name: 'Copied'})).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe(draw(head(), buildSearchReport(FULL_REPORT)));
    expect(screen.getByText('Copied', {selector: '[role=status]'})).toBeInTheDocument();
  });

  it('a refused clipboard shows the error and never "Copied"', async () => {
    const user = userEvent.setup();
    show();
    await screen.findByRole('heading', {name: 'Search report'});
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await user.click(screen.getByRole('button', {name: 'Copy'}));
    await user.click(await screen.findByRole('menuitem', {name: 'Copy as text'}));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(t('common', 'copyFailed')));
    expect(screen.queryByText('Copied')).toBeNull();
  });

  it('a read on focus keeps what is open, and closes Copy until it ends', async () => {
    const user = userEvent.setup();
    show();
    const pubmed = await row(/^PubMed/);
    await user.click(pubmed);
    await user.click(screen.getByRole('button', {name: 'Copy'}));
    expect(await screen.findByRole('menu')).toBeInTheDocument();

    const release = serveLater({...FULL_REPORT, title: 'New title'});
    comeBack();
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    const copy = screen.getByRole('button', {name: 'Copy'});
    expect(copy).toHaveAttribute('aria-disabled', 'true');
    expect(pubmed).toHaveAttribute('aria-expanded', 'true');
    await user.click(copy);
    expect(screen.queryByRole('menu')).toBeNull();

    release();
    expect(await screen.findByText('New title')).toBeInTheDocument();
    expect(pubmed).toBeInTheDocument();
    expect(pubmed).toHaveAttribute('aria-expanded', 'true');
    expect(copy).not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

it('an open report is read again when the searches of the project change', async () => {
  const client = newClient();
  show(client);
  expect(await screen.findByText(FULL_REPORT.title)).toBeInTheDocument();
  serve({...FULL_REPORT, title: 'New title'});
  // What every import, correction and withdrawal does.
  await act(() => client.invalidateQueries({queryKey: screeningKeys.project('p1')}));
  expect(await screen.findByText('New title')).toBeInTheDocument();
});

describe('SearchReportView gaps', () => {
  it('lists what is missing, each with the page where it is added, and changes nothing here', async () => {
    const user = userEvent.setup();
    const sent: string[] = [];
    server.events.on('request:start', ({request}) => void sent.push(request.method));
    show();
    const heading = await screen.findByRole('heading', {name: 'To complete before you submit'});
    const items = within(heading.parentElement as HTMLElement).getAllByRole('listitem');
    expect(items).toHaveLength(buildSearchReport(FULL_REPORT).gaps.length);
    for (const item of items) expect(within(item).getAllByRole('link')).toHaveLength(1);

    for (const button of screen.getAllByRole('button')) {
      if (!button.hasAttribute('aria-haspopup')) await user.click(button);
    }
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(new Set(sent)).toEqual(new Set(['GET']));
    server.events.removeAllListeners();

    await user.click(within(items.at(-1) as HTMLElement).getByRole('link', {name: 'Open Search'}));
    expect(screen.getByTestId('where')).toHaveTextContent('?tab=protocol&protocolTab=search');
  });
});
