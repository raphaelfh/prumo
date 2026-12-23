/**
 * A move while a row is half typed in the list it leaves or the list it joins, with the cursor still
 * in that row (a drag does not take focus). The typed text is in the list from its first character,
 * so the move keeps it: it becomes a row of its list and the add field empties.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {CriteriaPair} from '@/components/protocol/CriteriaField';
import {applyMove} from '@/hooks/protocol/applyMove';
import {useProtocolDocument, type ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const POP: ProtocolFieldKey = 'picots.population.inclusion';
const OUT: ProtocolFieldKey = 'picots.outcomes.inclusion';

function mount() {
  const fake = createProtocolServer({[POP]: ['Adults', 'Stroke'], [OUT]: ['AUROC']});
  server.use(...fake.handlers);
  const read = fake.read();
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const box: {doc: ProtocolDocumentApi | null} = {doc: null};
  const hand = (doc: ProtocolDocumentApi) => {
    box.doc = doc;
  };
  function Page() {
    'use no memo'; // kept: hands the page's state to the test
    const doc = useProtocolDocument('p1', read);
    hand(doc);
    return (
      <>
        <CriteriaPair doc={doc} includeKey={POP} excludeKey="picots.population.exclusion" />
        <CriteriaPair doc={doc} includeKey={OUT} excludeKey="picots.outcomes.exclusion" />
      </>
    );
  }
  render(
    <QueryClientProvider client={queryClient}>
      <Page />
    </QueryClientProvider>,
  );
  const doc = () => box.doc as ProtocolDocumentApi;
  return {
    inForm: (key: ProtocolFieldKey) => readValue(doc().form.getValues(), key),
    moveStroke: () => {
      let result: ReturnType<typeof applyMove> = null;
      act(() => {
        result = applyMove(doc(), POP, 1, 'outcomes');
      });
      return result;
    },
  };
}

async function typeIn(element: 'population' | 'outcomes', text: string) {
  await userEvent.click(screen.getByRole('button', {name: `Add include criterion for ${element}`}));
  await userEvent.keyboard(text);
  return screen.getByRole('textbox', {name: `${element}: Include`}) as HTMLTextAreaElement;
}

const rows = (element: string) =>
  screen.queryAllByRole('textbox', {name: new RegExp(`^${element}: Include \\d$`)}).map((row) => (row as HTMLTextAreaElement).value);

describe('a move while a row is half typed', () => {
  it('into that list: the typed text stays before the moved one, and more typing starts another', async () => {
    const page = mount();
    const field = await typeIn('outcomes', 'Hal');
    page.moveStroke();
    expect(page.inForm(OUT)).toEqual(['AUROC', 'Hal', 'Stroke']);
    expect(rows('outcomes')).toEqual(['AUROC', 'Hal', 'Stroke']);
    expect(field).toHaveFocus();
    expect(field).toHaveValue('');
    await userEvent.keyboard('f');
    expect(page.inForm(OUT)).toEqual(['AUROC', 'Hal', 'Stroke', 'f']);
  });

  it('out of that list: the typed text stays in it', async () => {
    const page = mount();
    const field = await typeIn('population', 'Hal');
    page.moveStroke();
    expect(page.inForm(POP)).toEqual(['Adults', 'Hal']);
    expect(page.inForm(OUT)).toEqual(['AUROC', 'Stroke']);
    expect(rows('population')).toEqual(['Adults', 'Hal']);
    expect(field).toHaveValue('');
  });

  it('into that list, typing the same criterion: nothing moves, and erasing it loses none', async () => {
    const page = mount();
    const field = await typeIn('outcomes', 'Stroke');
    expect(page.moveStroke()).toEqual({already: OUT, text: 'Stroke'});
    expect(field).toHaveValue('Stroke');
    await userEvent.clear(field);
    expect(page.inForm(POP)).toEqual(['Adults', 'Stroke']);
    expect(page.inForm(OUT)).toEqual(['AUROC']);
  });
});
