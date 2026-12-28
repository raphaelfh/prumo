/** Who saves the working strategy to the protocol is said only once it is known, in PubMed's row and in the box of an update. */
import {act, screen, waitFor} from '@testing-library/react';
import {focusManager} from '@tanstack/react-query';
import {http, HttpResponse} from 'msw';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {inPubmed, settle} from '@/test/helpers/pubmedRow';
import {
  lostAnswer,
  protocolNaming,
  renderSearch,
  rowAction,
  searchRow,
  servePubmed,
  serveSearches,
  serveStrategy,
  strategyRead,
  textStrategy,
} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';

const UNKNOWN = 'Not in the protocol yet.';
const DIFFERS = 'This query differs from the one of the last run.';
const KNOWN = [
  ['who can save it', true, 'Not in the protocol yet. Save it to the protocol in Search.'],
  ['who cannot', false, 'Not in the protocol yet. A manager saves it in Search.'],
] as const;

/** `GET /protocol` waits until `answer`; from then on it says what it was given. */
function start(ran: boolean) {
  const protocol = protocolNaming('PubMed');
  servePubmed();
  serveSearches(() => (ran ? [searchRow({id: 'ran', source: 'pubmed', query_origin: 'run_here', query_text: 'old[tiab]'})] : []));
  serveStrategy(strategyRead(textStrategy('asthma[tiab]'), 7));
  renderSearch(undefined, {protocol});
  let open = () => {};
  const gate = new Promise<void>((resolve) => (open = resolve));
  const who = {asked: 0, says: lostAnswer as () => Response};
  server.use(
    http.get('*/api/v1/projects/p1/protocol', async () => {
      who.asked += 1;
      await gate;
      return who.says();
    }),
  );
  return {
    asked: () => waitFor(() => expect(who.asked).toBeGreaterThan(0)),
    answer: async (canEdit: boolean | 'fails') => {
      who.says =
        canEdit === 'fails' ? lostAnswer : () => HttpResponse.json({ok: true, data: {...protocol.read(), can_edit: canEdit}});
      open();
      await settle();
    },
  };
}
/** The one line on where the strategy is. */
const rowSays = async () => (await inPubmed()).getByText(/^Not in the protocol yet/).textContent;
async function openUpdate() {
  await screen.findByRole('region', {name: 'Registers'});
  await settle();
  await rowAction('Update search', 'ran');
  return screen.findByRole('textbox', {name: 'PubMed query'});
}

afterEach(() => focusManager.setFocused(undefined));

describe("PubMed's row", () => {
  it.each(KNOWN)('says who saves it only once that is known: %s', async (_, canEdit, line) => {
    const {asked, answer} = start(false);
    await asked();
    await waitFor(async () => expect(await rowSays()).toBe(UNKNOWN));
    await answer(canEdit);
    expect(await rowSays()).toBe(line);
  });

  it('names nobody when that could not be read, and says it once it is', async () => {
    const {asked, answer} = start(false);
    await asked();
    await answer('fails');
    expect(await rowSays()).toBe(UNKNOWN);
    await answer(false);
    await act(() => focusManager.setFocused(false));
    await act(() => focusManager.setFocused(true));
    await waitFor(async () => expect(await rowSays()).toBe(KNOWN[1][2]));
  });
});

describe('the box of an update', () => {
  it.each(KNOWN)('opened before the answer, its note follows it: %s', async (_, canEdit, line) => {
    const {asked, answer} = start(true);
    const box = await openUpdate();
    await asked();
    expect(box).toHaveAccessibleDescription(`${UNKNOWN} ${DIFFERS}`);
    await answer(canEdit);
    expect(box).toHaveAccessibleDescription(`${line} ${DIFFERS}`);
    expect(box).toHaveValue('asthma[tiab]');
    expect(box).toHaveFocus();
  });

  it('names nobody when that could not be read', async () => {
    const {asked, answer} = start(true);
    const box = await openUpdate();
    await asked();
    await answer('fails');
    expect(box).toHaveAccessibleDescription(`${UNKNOWN} ${DIFFERS}`);
  });
});
