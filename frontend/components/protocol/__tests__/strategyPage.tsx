/** The search fields of the document over the real hook and the fake server. The test file brings its mocks. */
import {focusManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {expect} from 'vitest';

import {ProtocolField} from '@/components/protocol/ProtocolField';
import {ProtocolNotices} from '@/components/protocol/ProtocolNotices';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {DATABASE_QUERIES, editsOf, fieldId, readValue, type ProtocolFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

export const DATABASES = 'protocol_metadata.databases';
type Values = Parameters<typeof protocolReadWith>[0];

interface Options {
  values?: Values;
  over?: Partial<ProtocolRead>;
  read?: ProtocolRead;
  /** Ids before those of a field drawn outside the document. */
  idPrefix?: string;
  drafting?: boolean;
}

export function mountStrategy({values = {}, over = {}, read: given, idPrefix, drafting = false}: Options = {}) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers, http.get('*/api/v1/me/oauth-connections', () => HttpResponse.json({ok: true, data: []})));
  const read = given ?? protocolReadWith(values, over);
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const setDrafting = (on: boolean) => queryClient.setQueryData(protocolKeys.draft('p1'), on ? {draft: {id: 'd1', status: 'running'}} : {draft: null});
  setDrafting(drafting);
  const probe: {doc: ProtocolDocumentApi | null; goTo: ((key: ProtocolFieldKey) => void) | null} = {doc: null, goTo: null};
  function Harness() {
    'use no memo'; // kept: the harness hands the api to the test
    const doc = useProtocolDocument('p1', read);
    const goTo = useGoToField(doc);
    Object.assign(probe, {doc, goTo});
    return (
      <>
        {doc.ledger.clashes.length > 0 && <ProtocolNotices doc={doc} readerNote={null} />}
        <ProtocolField doc={doc} fieldKey="review_type" />
        <ProtocolField doc={doc} fieldKey={DATABASES} idPrefix={idPrefix} />
        <ProtocolField doc={doc} fieldKey="search_strategy" idPrefix={idPrefix} />
      </>
    );
  }
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const doc = () => probe.doc as ProtocolDocumentApi;
  return {
    ...view,
    fake,
    doc,
    setDrafting: (on: boolean) => act(() => void setDrafting(on)),
    /** A colleague saves, and the page reads it as the window comes back. Taken at once when nothing is edited. */
    colleagueSaves: async (written: Values) => {
      fake.externalWrite(written);
      const version = fake.versions();
      act(() => focusManager.setFocused(false));
      act(() => focusManager.setFocused(true));
      await waitFor(() => expect(queryClient.getQueryData<ProtocolRead>(protocolKeys.document('p1'))?.base_version).toBe(version));
      // The page takes it in the effect that follows.
      await act(async () => undefined);
    },
    goTo: (key: ProtocolFieldKey) => act(() => probe.goTo?.(key)),
    edits: () => editsOf(doc().form.getValues(), doc().ledger.read),
    queries: () => readValue(doc().form.getValues(), DATABASE_QUERIES) as unknown as Record<string, {query: string; state: string; base: string}>,
    save: async () => {
      let outcome = '';
      await act(async () => {
        outcome = await doc().save('');
      });
      return outcome;
    },
  };
}

export const pubmedBox = () => document.getElementById(fieldId('search_strategy')) as HTMLTextAreaElement;
export const queryBox = () => document.getElementById(fieldId(DATABASE_QUERIES)) as HTMLTextAreaElement;
export const tab = (name: string | RegExp) => screen.getByRole('tab', {name});
