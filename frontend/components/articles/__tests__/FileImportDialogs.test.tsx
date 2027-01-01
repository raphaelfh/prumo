/** The two file dialogs as one way in: a file goes to the dialog that reads it, without being picked again. */
import {useState} from 'react';
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {FileImportDialogs, type FileImportMethod} from '@/components/articles/FileImportDialogs';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';
import {server} from '@/test/mocks/server';

const RIS = new File(['TY  - JOUR\nTI  - Study one\nER  - \n'], 'refs.ris');
const NBIB = new File(['PMID- 11\nTI  - A\n\nPMID- 22\nTI  - B\n\n'], 'set.nbib');
const focusBack = vi.fn();

function Page({start}: {start: FileImportMethod}) {
  const [method, setMethod] = useState<FileImportMethod | null>(start);
  return (
    <>
      <button type="button" onClick={() => setMethod(start)}>
        Open again
      </button>
      <FileImportDialogs method={method} onMethodChange={setMethod} projectId="p1" onCloseAutoFocus={focusBack} />
    </>
  );
}

function renderPage(start: FileImportMethod) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}}});
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <Page start={start} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

const risInput = () => document.getElementById('ris-file-input') as HTMLInputElement;
const pubmedInput = () => screen.getByLabelText('Drop the PubMed file here, or choose it');
const inRis = () => screen.findByRole('dialog', {name: 'Import articles from RIS file'});
const inPubmed = () => screen.findByRole('dialog', {name: 'Import from PubMed'});

beforeEach(() => {
  focusBack.mockClear();
  usePubmedImportRuns.setState({runs: {}});
  server.use(
    http.get('*/api/v1/projects/:projectId/articles/import/ris/seen', () =>
      HttpResponse.json({ok: true, data: {imported_at: null, file_name: null, search: null}}),
    ),
  );
});

describe('FileImportDialogs', () => {
  it('a PubMed file picked in the RIS dialog opens in the PubMed one, ready to check', async () => {
    const user = renderPage('ris');
    await user.upload(risInput(), NBIB);
    await inPubmed();
    expect(await screen.findByText('set.nbib')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', {name: 'Check'})).toBeEnabled());
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
    // The dialog the file left did not send the focus behind the one that opened.
    expect(focusBack).not.toHaveBeenCalled();
  });

  it('a RIS file picked in the PubMed dialog opens in the RIS one, with its records', async () => {
    const user = renderPage('pubmed');
    await user.upload(pubmedInput(), RIS);
    await inRis();
    expect(await screen.findByText('1. Study one')).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1));
    expect(focusBack).not.toHaveBeenCalled();
  });

  it('closing gives the focus back, and the next opening starts empty', async () => {
    const user = renderPage('pubmed');
    await user.upload(pubmedInput(), new File(['PMID- 11\n'], 'one.nbib'));
    expect(await screen.findByText('one.nbib')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(focusBack).toHaveBeenCalledOnce());
    await user.click(screen.getByRole('button', {name: 'Open again'}));
    await inPubmed();
    expect(screen.queryByText('one.nbib')).toBeNull();
  });

  it('a file handed over does not wait behind an import that is over', async () => {
    usePubmedImportRuns.setState({runs: {p1: {runId: 's1', settled: true}}});
    const user = renderPage('ris');
    await user.upload(risInput(), NBIB);
    await waitFor(() => expect(screen.getByRole('button', {name: 'Check'})).toBeEnabled());
  });
});
