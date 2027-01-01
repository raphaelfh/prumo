/** Correcting and withdrawing a search, from the row's menu. */
import {fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {delay, http, HttpResponse} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {renderSearch, rowActions, searchRow, clickTwice, serveSearches} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import type {SearchRow} from '@/services/searchService';

const ONE_URL = '*/api/v1/projects/p1/searches/s1';
const WITHDRAW_URL = `${ONE_URL}/withdraw`;

const mine = (over: Partial<SearchRow> = {}) => searchRow({can_change: true, ...over});

const ok = () => HttpResponse.json({ok: true, data: {}});
const refused = (status: number, message: string, details?: object) =>
  HttpResponse.json({ok: false, error: {code: 'VALIDATION_ERROR', message, details}}, {status});

/** Serves PATCH; keeps the bodies sent. */
function serveCorrect(answer: () => Response | Promise<Response> = ok) {
  const bodies: unknown[] = [];
  server.use(
    http.patch(ONE_URL, async ({request}) => {
      bodies.push(await request.json());
      return answer();
    }),
  );
  return bodies;
}

const menuButton = () => screen.findByRole('button', {name: 'More actions'});

async function choose(user: ReturnType<typeof userEvent.setup>, item: 'Correct' | 'Withdraw') {
  await user.click(await menuButton());
  await user.click(await screen.findByRole('menuitem', {name: item}));
}

async function openCorrect(rows: () => SearchRow[] = () => [mine()]) {
  serveSearches(rows);
  const user = userEvent.setup();
  renderSearch();
  await choose(user, 'Correct');
  const dialog = await screen.findByRole('dialog', {name: 'Correct this search'});
  const save = () => within(dialog).getByRole('button', {name: 'Save'});
  return {user, dialog, save};
}

async function pickSource(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement, name: string) {
  await user.click(within(dialog).getByRole('combobox', {name: 'Where the references came from'}));
  await user.click(await screen.findByRole('option', {name}));
}

describe('the menu', () => {
  it('is absent when the person cannot change the search, as for a viewer', async () => {
    serveSearches(() => [searchRow({can_change: false})], false);
    renderSearch();
    await screen.findByText('Embase');
    expect(screen.queryByRole('button', {name: 'More actions'})).not.toBeInTheDocument();
  });

  it('offers only Withdraw for a search run here', async () => {
    serveSearches(() => [mine({source: 'pubmed', query_origin: 'run_here'})]);
    const user = userEvent.setup();
    renderSearch();
    await user.click(await menuButton());
    expect(await screen.findByRole('menuitem', {name: 'Withdraw'})).toBeInTheDocument();
    expect(screen.queryByRole('menuitem', {name: 'Correct'})).not.toBeInTheDocument();
  });

  it('has nothing to change on a withdrawn search', async () => {
    serveSearches(() => [mine({withdrawn_at: '2026-12-02T10:00:00Z', withdrawn_by_name: 'Ana'})]);
    const user = userEvent.setup();
    renderSearch();
    await user.click(await screen.findByRole('button', {name: '1 withdrawn run, no longer reported as a source'}));
    await screen.findByText(/Withdrawn by Ana/);
    expect(await rowActions()).toEqual(['Log it again']);
  });
});

describe('the details', () => {
  it('show platform, limits, who logged it and the last correction, when present', async () => {
    serveSearches(() => [
      mine({platform: 'Ovid', limits_note: 'English only', corrected_at: '2026-12-05T12:00:00Z'}),
    ]);
    const user = userEvent.setup();
    renderSearch();
    await user.click(await screen.findByRole('button', {name: 'Show the query'}));
    for (const text of ['Platform', 'Ovid', 'Limits used', 'English only', 'Logged by Ana', 'Corrected on Dec 5, 2026']) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
  });

  it('says nothing of what is absent', async () => {
    serveSearches(() => [searchRow({created_by_name: null})]);
    const user = userEvent.setup();
    renderSearch();
    await user.click(await screen.findByRole('button', {name: 'Show the query'}));
    expect(screen.queryByText(/Platform|Limits used|Logged by|Corrected on/)).not.toBeInTheDocument();
  });
});

describe('correct', () => {
  it('only the changed fields are sent', async () => {
    const bodies = serveCorrect();
    const {user, dialog, save} = await openCorrect(() => [mine({platform: 'Ovid'})]);
    expect(within(dialog).getByText('The old values are kept with the search.')).toBeInTheDocument();
    expect(save()).toBeDisabled();

    await user.type(within(dialog).getByRole('textbox', {name: 'Platform (optional)'}), ' SP');
    await user.type(within(dialog).getByRole('textbox', {name: 'Platform (optional)'}), '{Backspace>3}');
    expect(save()).toBeDisabled();

    await user.clear(within(dialog).getByRole('textbox', {name: 'Platform (optional)'}));
    await user.type(within(dialog).getByRole('textbox', {name: 'Limits used (optional)'}), 'English only');
    await user.click(save());

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bodies).toEqual([{platform: null, limits_note: 'English only'}]);
    await waitFor(async () => expect(await menuButton()).toHaveFocus());
  });

  it('Save waits for a real change, and a kept date ahead of today does not stop one', async () => {
    const bodies = serveCorrect();
    const {user, dialog, save} = await openCorrect(() => [mine({platform: 'Ovid', searched_on: '2999-01-01'})]);
    const count = within(dialog).getByRole('textbox', {name: 'Records the site showed (optional)'});
    await user.type(within(dialog).getByRole('textbox', {name: 'Platform (optional)'}), ' ');
    await user.clear(count);
    await user.type(count, '0812');
    expect(save()).toBeDisabled();
    await user.clear(count);
    await user.type(count, '813');
    await user.click(save());
    await waitFor(() => expect(bodies).toEqual([{reported_count: 813}]));
  });

  it('entering other needs both name and kind; leaving it sends neither', async () => {
    const bodies = serveCorrect();
    const {user, dialog, save} = await openCorrect();
    await pickSource(user, dialog, 'Other');
    await user.click(save());
    expect(await within(dialog).findByText('Write the name of the source.')).toBeInTheDocument();
    expect(bodies).toEqual([]);
    await user.type(within(dialog).getByRole('textbox', {name: 'Name of the source'}), 'PsycINFO');
    await user.click(save());
    await waitFor(() => expect(bodies).toEqual([{source: 'other', source_label: 'PsycINFO', kind: 'database'}]));
  });

  it('the focus follows the screen: an empty name of Other comes before the date', async () => {
    serveCorrect();
    const {user, dialog, save} = await openCorrect();
    await pickSource(user, dialog, 'Other');
    await user.clear(within(dialog).getByLabelText('Date of the search'));
    await user.click(save());
    expect(await within(dialog).findByText('Write the name of the source.')).toBeInTheDocument();
    await waitFor(() => expect(within(dialog).getByRole('textbox', {name: 'Name of the source'})).toHaveFocus());
  });

  it('leaving other sends the source alone', async () => {
    const bodies = serveCorrect();
    const {user, dialog, save} = await openCorrect(() => [mine({source: 'other', source_label: 'PsycINFO'})]);
    await pickSource(user, dialog, 'Scopus');
    await user.click(save());
    await waitFor(() => expect(bodies).toEqual([{source: 'scopus'}]));
  });

  it('changing from or to PubMed with records says what to do', async () => {
    serveCorrect(() => refused(422, 'server words', {field: 'source'}));
    const {user, dialog, save} = await openCorrect();
    await pickSource(user, dialog, 'PubMed');
    await user.click(save());

    const select = within(dialog).getByRole('combobox', {name: 'Where the references came from'});
    const message = await within(dialog).findByText(
      'This search already has records, and PubMed numbers them differently. Withdraw it and import the file again under the right source.',
    );
    expect(select).toHaveAttribute('aria-invalid', 'true');
    expect(select.getAttribute('aria-describedby')).toContain(message.id);
    expect(within(dialog).queryByText('server words')).not.toBeInTheDocument();
    expect(select).toHaveTextContent('PubMed');

    await user.click(within(dialog).getByRole('button', {name: 'Withdraw'}));
    const confirm = await screen.findByRole('alertdialog', {name: 'Withdraw this search?'});
    await waitFor(() => expect(within(confirm).getByRole('button', {name: 'Cancel'})).toHaveFocus());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it.each([
    [422, 'This search has been corrected too many times. Withdraw it and log it again.'],
    [403, "Only the search's creator or a manager may change it"],
  ])('a %s shows the server sentence and keeps the values', async (status, sentence) => {
    serveCorrect(() => refused(status, sentence));
    const {user, dialog, save} = await openCorrect();
    const platform = within(dialog).getByRole('textbox', {name: 'Platform (optional)'});
    await user.type(platform, 'Ovid');
    await user.click(save());
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(sentence);
    expect(platform).toHaveValue('Ovid');
    expect(within(dialog).queryByRole('button', {name: 'Withdraw'})).not.toBeInTheDocument();
  });

  it('a refused count is said beside its field', async () => {
    const sentence = 'This search has no records. Its count must be 0, or withdraw it and log it again with a reason.';
    serveCorrect(() => refused(422, sentence, {field: 'reported_count'}));
    const {user, dialog, save} = await openCorrect();
    const count = within(dialog).getByRole('textbox', {name: 'Records the site showed (optional)'});
    await user.clear(count);
    await user.type(count, '5');
    await user.click(save());
    const message = await within(dialog).findByText(sentence);
    expect(count).toHaveAttribute('aria-invalid', 'true');
    expect(count.getAttribute('aria-describedby')).toContain(message.id);
    expect(count).toHaveValue('5');
  });

  it('disables Save while its request runs', async () => {
    let answer = () => {};
    const bodies = serveCorrect(() => new Promise<Response>((resolve) => (answer = () => resolve(ok()))));
    const {user, dialog, save} = await openCorrect();
    await user.type(within(dialog).getByRole('textbox', {name: 'Platform (optional)'}), 'Ovid');
    await user.click(save());
    await waitFor(() => expect(bodies).toHaveLength(1));
    expect(save()).toBeDisabled();
    answer();
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('saves once for two clicks in one tick', async () => {
    const bodies = serveCorrect(async () => {
      await delay(20);
      return ok();
    });
    const {user, dialog, save} = await openCorrect();
    await user.type(within(dialog).getByRole('textbox', {name: 'Platform (optional)'}), 'Ovid');
    await clickTwice(save());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(bodies).toHaveLength(1);
  });

  it('returns the focus to the menu of a row that moved to the other group', async () => {
    let row = mine();
    serveCorrect(() => {
      row = mine({source: 'clinicaltrials', kind: 'register'});
      return ok();
    });
    const {user, dialog, save} = await openCorrect(() => [row]);
    await pickSource(user, dialog, 'ClinicalTrials.gov');
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const registers = within(screen.getByRole('region', {name: 'Registers'}));
    await waitFor(() => expect(registers.getByRole('button', {name: 'More actions'})).toHaveFocus());
  });

  it('a corrected date that puts the run behind another opens its fold for the focus', async () => {
    let rows = [mine(), searchRow({id: 's0', searched_on: '2026-11-01'})];
    serveCorrect(() => {
      rows = [mine({searched_on: '2026-10-01'}), rows[1]];
      return ok();
    });
    const {user, dialog, save} = await openCorrect(() => rows);
    fireEvent.change(within(dialog).getByLabelText('Date of the search'), {target: {value: '2026-10-01'}});
    await user.click(save());
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const list = await screen.findByRole('list', {name: '1 other run, also counted in PRISMA'});
    await waitFor(() => expect(within(list).getByRole('button', {name: 'More actions'})).toHaveFocus());
  });

  it('returns the focus to the menu when closed without saving', async () => {
    const {user} = await openCorrect();
    await user.keyboard('{Escape}');
    await waitFor(async () => expect(await menuButton()).toHaveFocus());
  });
});

describe('withdraw', () => {
  it('asks first, then strikes the row and keeps the focus on it', async () => {
    let row = mine();
    let answer = () => {};
    let sent = 0;
    server.use(
      http.post(WITHDRAW_URL, () => {
        sent += 1;
        return new Promise<Response>((resolve) => {
          answer = () => {
            row = searchRow({withdrawn_at: '2026-12-02T10:00:00Z', withdrawn_by_name: 'Ana'});
            resolve(ok());
          };
        });
      }),
    );
    serveSearches(() => [row]);
    const user = userEvent.setup();
    renderSearch();
    await choose(user, 'Withdraw');

    const confirm = await screen.findByRole('alertdialog', {name: 'Withdraw this search?'});
    await waitFor(() => expect(within(confirm).getByRole('button', {name: 'Cancel'})).toHaveFocus());
    expect(confirm).toHaveAccessibleDescription(
      'Its articles stay in the project and are still counted in PRISMA, but this search, with its date and query, is no longer reported as their source. This cannot be undone.',
    );
    const action = within(confirm).getByRole('button', {name: 'Withdraw'});
    await user.click(action);
    await waitFor(() => expect(sent).toBe(1));
    expect(action).toBeDisabled();

    answer();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    // Its fold opened by itself.
    const item = document.querySelector<HTMLElement>('[data-search-id="s1"]')!;
    expect(screen.getByRole('list', {name: '1 withdrawn run, no longer reported as a source'})).toContainElement(item);
    expect(within(item).getByText('Embase').closest('s')).not.toBeNull();
    await waitFor(() => expect(within(item).getByRole('button', {name: 'More actions'})).toHaveFocus());
  });

  it('a withdrawn run of a source with another live one takes the focus in its fold, and opens nothing later', async () => {
    let rows = [mine(), mine({id: 's0', searched_on: '2026-10-01'})];
    server.use(
      http.post(WITHDRAW_URL, () => {
        rows = [searchRow({withdrawn_at: '2026-12-02T10:00:00Z', withdrawn_by_name: 'Ana'}), rows[1]];
        return ok();
      }),
    );
    serveSearches(() => rows);
    const user = userEvent.setup();
    renderSearch();
    await choose(user, 'Withdraw');
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', {name: 'Withdraw'}));
    await waitFor(() => expect(document.querySelector('[data-search-id="s1"] [data-row-menu]')).toHaveFocus());
    expect(document.querySelector('[data-search-id="s0"]')).toBeInTheDocument();
    const fold = screen.getByRole('button', {name: '1 withdrawn run, no longer reported as a source'});
    await user.click(fold);
    expect(fold).toHaveAttribute('aria-expanded', 'false');
  });

  it('withdraws once for two clicks in one tick', async () => {
    let sent = 0;
    server.use(
      http.post(WITHDRAW_URL, async () => {
        sent += 1;
        await delay(20);
        return ok();
      }),
    );
    serveSearches(() => [mine()]);
    const user = userEvent.setup();
    renderSearch();
    await choose(user, 'Withdraw');
    const confirm = await screen.findByRole('alertdialog');
    await clickTwice(within(confirm).getByRole('button', {name: 'Withdraw'}));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(sent).toBe(1);
  });

  it('keeps the dialog and says why when refused', async () => {
    server.use(http.post(WITHDRAW_URL, () => refused(403, "Only the search's creator or a manager may change it")));
    serveSearches(() => [mine()]);
    const user = userEvent.setup();
    renderSearch();
    await choose(user, 'Withdraw');
    const confirm = await screen.findByRole('alertdialog');
    await user.click(within(confirm).getByRole('button', {name: 'Withdraw'}));
    expect(await within(confirm).findByRole('alert')).toHaveTextContent('creator or a manager');
    await user.click(within(confirm).getByRole('button', {name: 'Cancel'}));
    await waitFor(async () => expect(await menuButton()).toHaveFocus());
  });
});
