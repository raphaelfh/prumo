/**
 * WhoDecides — the choice of who decides in Settings: what is preselected, the
 * preview a changed choice asks for, the confirmation, the refusals and the
 * reasons an option is off. Real English copy.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {toast} from 'sonner';

import {config as fixture} from '@/components/screening/__tests__/screening.fixtures';
import {WhoDecides, WhoDecidesRead} from '@/components/screening/WhoDecides';
import {TooltipProvider} from '@/components/ui/tooltip';
import type {
  ScreeningPolicyPreview,
  ScreeningPolicyRead,
  ScreeningConfigRead,
} from '@/services/screeningService';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();

const POLICY_URL = '*/api/v1/projects/:projectId/screening/policy';
const PREVIEW_URL = `${POLICY_URL}/preview`;
const TA = 'Who decides: title and abstract';
const FT = 'Who decides: full text';
const ONE = 'One person decides';
const TWO = "Two people decide, without seeing each other's answers";
const NO_FT = 'No full-text step';

const NONE_STORED: ScreeningPolicyRead = {
  title_abstract: null,
  full_text: null,
  reviewer_capable: 2,
  can_remove_full_text: true,
  ai_needs_full_text: false,
};

function stored(overrides: Partial<ScreeningPolicyRead> = {}): ScreeningPolicyRead {
  return {
    ...NONE_STORED,
    title_abstract: {id: 'ta-1', decides: 'two_people', ai_match: false, match_shows: 'after'},
    full_text: {id: 'ft-1', decides: 'two_people', ai_match: false, match_shows: 'after'},
    ...overrides,
  };
}

const NOTHING = {decided_stay: 0, reopen: 0, stop_waiting: 0};

function preview(overrides: Partial<ScreeningPolicyPreview> = {}): ScreeningPolicyPreview {
  return {title_abstract: NOTHING, full_text: NOTHING, affected: 0, affected_titles: [], ...overrides};
}

const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const fail = (status: number, code: string, details?: Record<string, unknown>) =>
  HttpResponse.json({ok: false, error: {code, message: code, details}}, {status});

/** Serves the read (`reads` in order, the last one repeating) and the preview; records the bodies. */
function serve({reads = [NONE_STORED], result = preview()}: {reads?: ScreeningPolicyRead[]; result?: ScreeningPolicyPreview} = {}) {
  const seen = {previews: [] as unknown[], saves: [] as unknown[]};
  let read = 0;
  server.use(
    http.get(POLICY_URL, () => ok(reads[Math.min(read++, reads.length - 1)])),
    http.post(PREVIEW_URL, async ({request}) => {
      seen.previews.push(await request.json());
      return ok(result);
    }),
    http.put(POLICY_URL, async ({request}) => {
      seen.saves.push(await request.json());
      return ok(stored());
    }),
  );
  return seen;
}

function renderWho() {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}, mutations: {retry: false}}});
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter>
          <WhoDecides projectId="p1" config={fixture({can_manage: true})} />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const group = (name: string) => screen.findByRole('radiogroup', {name});
const radio = async (groupName: string, name: string) => within(await group(groupName)).getByRole('radio', {name});
const save = () => screen.getByRole('button', {name: 'Save'});
const saveReady = () => waitFor(() => expect(save()).toHaveAttribute('aria-disabled', 'false'));

beforeEach(() => {
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

describe('WhoDecides', () => {
  // jsdom has no layout: this pins the class contract.
  it('gives a finger 44px for each option, in a row as tall', async () => {
    serve();
    renderWho();
    const option = await radio(TA, ONE);
    expect(option).toHaveClass('[@media(pointer:coarse)]:after:-inset-[15px]');
    expect(option.parentElement).toHaveClass('[@media(pointer:coarse)]:min-h-11');
  });

  it('preselects one person in both phases when nothing is stored, and saves it', async () => {
    const seen = serve();
    const user = userEvent.setup();
    renderWho();

    expect(await radio(TA, ONE)).toBeChecked();
    expect(await radio(FT, ONE)).toBeChecked();
    await saveReady();
    await user.click(save());

    await waitFor(() =>
      expect(seen.saves).toEqual([
        {
          title_abstract: 'one_person',
          full_text: 'one_person',
          expected_title_abstract_id: null,
          expected_full_text_id: null,
          confirmed_affected: null,
          mark_selected: false,
        },
      ]),
    );
    expect(seen.previews[0]).toEqual({title_abstract: 'one_person', full_text: 'one_person'});
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Saved who decides'));
  });

  it('shows the stored choices with nothing to save and asks for no preview', async () => {
    const seen = serve({reads: [stored()]});
    renderWho();

    expect(await radio(TA, TWO)).toBeChecked();
    expect(await radio(FT, TWO)).toBeChecked();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    expect(seen.previews).toEqual([]);
  });

  it('shows guidance only under the chosen line, described on its radio', async () => {
    serve();
    const user = userEvent.setup();
    renderWho();

    expect(await radio(TA, ONE)).toHaveAccessibleDescription(
      'Accepted by Cochrane, but finds fewer studies than two people.',
    );
    expect(await radio(FT, ONE)).toHaveAccessibleDescription('Cochrane asks for two people.');
    expect(screen.queryByText(/Settle differences together/)).toBeNull();

    await user.click(await radio(TA, TWO));

    expect(await radio(TA, TWO)).toHaveAccessibleDescription(
      'Finds more studies than one person. Settle differences together.',
    );
    expect(screen.queryByText(/finds fewer studies/)).toBeNull();

    await user.click(await radio(FT, TWO));
    expect(await radio(FT, TWO)).toHaveAccessibleDescription('What Cochrane asks for. Settle differences together.');
  });

  it('offers no AI choice with an API that has none', async () => {
    serve();
    const {container} = renderWho();
    await group(TA);

    expect(container.textContent).not.toMatch(/\bAI\b/);
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.getAllByRole('radio')).toHaveLength(5);
  });

  it('takes two people at full text in one click', async () => {
    serve();
    const user = userEvent.setup();
    renderWho();
    await group(FT);

    const shortcut = screen.getByRole('button', {name: 'Use two people'});
    // It belongs to the "One person decides" line, not to "No full-text step" below it.
    expect(shortcut.parentElement).toContainElement(screen.getByText('Cochrane asks for two people.'));
    await user.click(shortcut);

    expect(await radio(FT, TWO)).toBeChecked();
    // The button is gone; focus goes to what it chose.
    expect(await radio(FT, TWO)).toHaveFocus();
    expect(await radio(TA, ONE)).toBeChecked();
    expect(screen.queryByRole('button', {name: 'Use two people'})).toBeNull();
  });

  it('turns two people off, with the reason, when fewer than two members can screen', async () => {
    serve({reads: [{...NONE_STORED, reviewer_capable: 1}]});
    renderWho();

    for (const name of [TA, FT]) {
      expect(await radio(name, TWO)).toBeDisabled();
      expect(await radio(name, TWO)).toHaveAccessibleDescription('Needs two members who can screen');
      const way = within(await group(name)).getByRole('link', {name: 'Invite a colleague'});
      expect(way).toHaveAttribute('href', expect.stringContaining('?tab=settings&section=team'));
    }
    expect(screen.queryByRole('button', {name: 'Use two people'})).toBeNull();
  });

  it('keeps a stored two-people choice selectable after the team shrank', async () => {
    serve({reads: [stored({reviewer_capable: 1})]});
    const user = userEvent.setup();
    renderWho();

    await user.click(await radio(TA, ONE));

    expect(await radio(TA, TWO)).toBeEnabled();
  });

  it('keeps the full-text step once it has answers, and says why', async () => {
    serve({reads: [stored({can_remove_full_text: false})]});
    renderWho();

    expect(await radio(FT, NO_FT)).toBeDisabled();
    expect(await radio(FT, NO_FT)).toHaveAccessibleDescription('Full text already has answers, so the step stays');
    expect(within(await group(TA)).queryByRole('radio', {name: NO_FT})).toBeNull();
  });

  it('says what a change moves, per phase, leaving zeros out', async () => {
    serve({
      reads: [stored()],
      result: preview({
        title_abstract: {decided_stay: 312, reopen: 0, stop_waiting: 45},
        full_text: {decided_stay: 1, reopen: 3, stop_waiting: 1},
      }),
    });
    const user = userEvent.setup();
    renderWho();

    await user.click(await radio(TA, ONE));

    expect(
      await screen.findByText(
        'Title and abstract: 312 decided articles stay. 45 no longer wait for a second person.',
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        'Full text: 1 decided article stays. 1 no longer waits for a second person. 3 will wait under To resolve.',
      ),
    ).toBeInTheDocument();
  });

  it('says one record will wait under To resolve, and nothing for a phase nothing happens to', async () => {
    serve({reads: [stored()], result: preview({title_abstract: {...NOTHING, reopen: 1}})});
    const user = userEvent.setup();
    renderWho();

    await user.click(await radio(FT, NO_FT));

    expect(await screen.findByText('Title and abstract: 1 will wait under To resolve.')).toBeInTheDocument();
    expect(screen.queryByText(/^Full text:/)).toBeNull();
  });

  it('holds Save until the preview arrives', async () => {
    serve({reads: [stored()]});
    let arrive = () => {};
    const held = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    server.use(
      http.post(PREVIEW_URL, async () => {
        await held;
        return ok(preview());
      }),
    );
    const user = userEvent.setup();
    renderWho();

    await user.click(await radio(TA, ONE));

    expect(await screen.findByText('Checking what would change…')).toBeInTheDocument();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    arrive();
    await saveReady();
  });

  it('offers a retry when the preview fails, and saves once it works', async () => {
    serve({reads: [stored()]});
    let failed = true;
    server.use(http.post(PREVIEW_URL, () => (failed ? fail(500, 'INTERNAL_ERROR') : ok(preview()))));
    const user = userEvent.setup();
    renderWho();

    await user.click(await radio(TA, ONE));
    expect(await screen.findByText('Could not check what would change.')).toBeInTheDocument();
    expect(save()).toHaveAttribute('aria-disabled', 'true');

    failed = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    await saveReady();
  });

  it('asks before a change that moves articles with extraction data, and sends the count', async () => {
    const seen = serve({
      reads: [stored()],
      result: preview({affected: 3, affected_titles: ['Alpha trial', 'Beta trial']}),
    });
    const user = userEvent.setup();
    renderWho();

    await user.click(await radio(TA, ONE));
    await saveReady();
    await user.click(save());

    const dialog = await screen.findByRole('dialog', {name: 'Change who decides?'});
    expect(dialog).toHaveTextContent(
      '3 articles with extraction or quality data may enter or leave the included list. Their data stays.',
    );
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
    expect(within(dialog).getByText('Alpha trial')).toBeInTheDocument();
    expect(within(dialog).getByText('Beta trial')).toBeInTheDocument();
    expect(within(dialog).getByText('and 1 more')).toBeInTheDocument();
    expect(seen.saves).toEqual([]);

    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen.saves).toEqual([]);

    await user.click(save());
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', {name: 'Save'}));

    await waitFor(() =>
      expect(seen.saves).toEqual([expect.objectContaining({confirmed_affected: 3, mark_selected: false})]),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  const startsWith = (affected: number) =>
    serve({result: preview({affected, affected_titles: ['Alpha trial', 'Beta trial'].slice(0, affected)})});
  const openStart = async (user: ReturnType<typeof userEvent.setup>) => {
    await group(TA);
    await saveReady();
    await user.click(save());
    return screen.findByRole('dialog', {name: 'Start screening?'});
  };
  const MARK = 'Mark them as selected outside prumo. You find them under Externally selected.';
  const tick = (dialog: HTMLElement, name = MARK) => within(dialog).getByRole('checkbox', {name});

  it('asks when screening starts over articles with data, and marks them unless unticked', async () => {
    const seen = startsWith(3);
    const user = userEvent.setup();
    renderWho();

    const dialog = await openStart(user);
    expect(dialog).toHaveTextContent(
      '3 articles already have extraction or quality data. Once screening starts, Included articles shows only what screening includes. Nothing is deleted.',
    );
    expect(dialog).not.toHaveTextContent('may enter or leave');
    expect(within(dialog).getByText('Alpha trial')).toBeInTheDocument();
    expect(within(dialog).getByText('and 1 more')).toBeInTheDocument();
    expect(tick(dialog)).toBeChecked();
    await user.click(within(dialog).getByRole('button', {name: 'Save'}));

    await waitFor(() =>
      expect(seen.saves).toEqual([
        {
          title_abstract: 'one_person',
          full_text: 'one_person',
          expected_title_abstract_id: null,
          expected_full_text_id: null,
          confirmed_affected: 3,
          mark_selected: true,
        },
      ]),
    );
  });

  it('starts without marking when the tick is off', async () => {
    const seen = startsWith(2);
    const user = userEvent.setup();
    renderWho();

    const dialog = await openStart(user);
    await user.click(tick(dialog));
    expect(tick(dialog)).not.toBeChecked();
    await user.click(within(dialog).getByRole('button', {name: 'Save'}));

    await waitFor(() =>
      expect(seen.saves).toEqual([expect.objectContaining({confirmed_affected: 2, mark_selected: false})]),
    );
  });

  it('words one article in the singular', async () => {
    startsWith(1);
    const user = userEvent.setup();
    renderWho();

    const dialog = await openStart(user);

    expect(dialog).toHaveTextContent(
      '1 article already has extraction or quality data. Once screening starts, Included articles shows only what screening includes. Nothing is deleted.',
    );
    expect(tick(dialog, 'Mark it as selected outside prumo. You find it under Externally selected.')).toBeChecked();
  });

  it('keeps the choice and the tick when the count to confirm changed', async () => {
    const seen = {saves: [] as unknown[]};
    let affected = 1;
    serve();
    server.use(
      http.post(PREVIEW_URL, () => ok(preview({affected, affected_titles: []}))),
      http.put(POLICY_URL, async ({request}) => {
        seen.saves.push(await request.json());
        if (seen.saves.length > 1) return ok(stored());
        affected = 2;
        return fail(409, 'SCREENING_CONFIRM_NEEDED', {affected});
      }),
    );
    const user = userEvent.setup();
    renderWho();

    await user.click(await radio(TA, TWO));
    const first = await openStart(user);
    await user.click(within(first).getByRole('checkbox'));
    await user.click(within(first).getByRole('button', {name: 'Save'}));

    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(await radio(TA, TWO)).toBeChecked();
    const again = await openStart(user);
    expect(again).toHaveTextContent('2 articles already have');
    expect(tick(again)).not.toBeChecked();
    await user.click(within(again).getByRole('button', {name: 'Save'}));

    await waitFor(() =>
      expect(seen.saves[1]).toEqual(
        expect.objectContaining({title_abstract: 'two_people', confirmed_affected: 2, mark_selected: false}),
      ),
    );
  });

  it('sends nothing when starting is cancelled', async () => {
    const seen = startsWith(2);
    const user = userEvent.setup();
    renderWho();

    const dialog = await openStart(user);
    await user.click(within(dialog).getByRole('button', {name: 'Cancel'}));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen.saves).toEqual([]);
  });

  it('reaches and changes the tick by keyboard', async () => {
    const seen = startsWith(2);
    const user = userEvent.setup();
    renderWho();

    const dialog = await openStart(user);
    for (let step = 0; step < 5 && document.activeElement !== tick(dialog); step += 1) await user.tab();
    expect(tick(dialog)).toHaveFocus();
    await user.keyboard(' ');
    expect(tick(dialog)).not.toBeChecked();
    within(dialog).getByRole('button', {name: 'Save'}).focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(seen.saves).toEqual([expect.objectContaining({mark_selected: false})]));
  });

  it('keeps focus on Save after the question is confirmed', async () => {
    serve({reads: [NONE_STORED, stored()], result: preview({affected: 1, affected_titles: ['Alpha trial']})});
    const user = userEvent.setup();
    renderWho();

    const dialog = await openStart(user);
    within(dialog).getByRole('button', {name: 'Save'}).focus();
    await user.keyboard('{Enter}');

    const chosen = await radio(TA, TWO);
    await waitFor(() => expect(chosen).toBeChecked());
    expect(save()).toHaveFocus();
    // A browser drops the focus of a natively disabled button; jsdom does not.
    expect(save()).toBeEnabled();
  });

  it('sends one save when Save is pressed again while the first one runs', async () => {
    const seen = serve();
    let finish = () => {};
    const running = new Promise<void>((resolve) => {
      finish = resolve;
    });
    server.use(
      http.put(POLICY_URL, async ({request}) => {
        seen.saves.push(await request.json());
        await running;
        return ok(stored());
      }),
    );
    const user = userEvent.setup();
    renderWho();
    await saveReady();

    await user.click(save());
    await waitFor(() => expect(seen.saves).toHaveLength(1));
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    await user.click(save());
    await user.keyboard('{Enter}');
    finish();

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(toast.success).toHaveBeenCalledTimes(1);
    expect(seen.saves).toHaveLength(1);
  });

  it('sends nothing when Save is pressed with nothing to save', async () => {
    const seen = serve({reads: [stored()]});
    const user = userEvent.setup();
    renderWho();

    await group(TA);
    save().focus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seen.previews).toEqual([]);
    expect(seen.saves).toEqual([]);
  });

  it('reloads the choices on a stale save and keeps the selection', async () => {
    const newer = stored({full_text: {id: 'ft-2', decides: 'one_person', ai_match: false, match_shows: 'after'}});
    const seen = serve({reads: [stored(), newer]});
    server.use(
      http.put(POLICY_URL, async ({request}) => {
        seen.saves.push(await request.json());
        return seen.saves.length === 1 ? fail(409, 'SCREENING_POLICY_CHANGED') : ok(newer);
      }),
    );
    const user = userEvent.setup();
    renderWho();

    await user.click(await radio(TA, ONE));
    await saveReady();
    await user.click(save());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'Who decides changed while this was open. It has been reloaded; check your choice and save again.',
      ),
    );
    await waitFor(async () => expect(await radio(FT, ONE)).toBeChecked());
    expect(await radio(TA, ONE)).toBeChecked();
    await saveReady();
    await user.click(save());

    await waitFor(() =>
      expect(seen.saves[1]).toEqual(
        expect.objectContaining({
          title_abstract: 'one_person',
          full_text: 'one_person',
          expected_title_abstract_id: 'ta-1',
          expected_full_text_id: 'ft-2',
        }),
      ),
    );
  });

  it('reloads the preview when the server asks to confirm another count', async () => {
    serve({reads: [stored()]});
    let affected = 0;
    server.use(
      http.post(PREVIEW_URL, () => ok(preview({affected, affected_titles: affected ? ['Alpha trial'] : []}))),
      http.put(POLICY_URL, () => {
        affected = 1;
        return fail(409, 'SCREENING_CONFIRM_NEEDED', {affected: 1});
      }),
    );
    const user = userEvent.setup();
    renderWho();

    await user.click(await radio(TA, ONE));
    await saveReady();
    await user.click(save());
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'The articles this change affects are different now. Save again to check them.',
      ),
    );
    await saveReady();
    expect(await radio(TA, ONE)).toBeChecked();
    await user.click(save());

    const dialog = await screen.findByRole('dialog', {name: 'Change who decides?'});
    expect(dialog).toHaveTextContent(
      '1 article with extraction or quality data may enter or leave the included list. Its data stays.',
    );
    expect(within(dialog).queryByText(/more$/)).toBeNull();
  });

  it.each([
    ['SCREENING_TOO_FEW_REVIEWERS', 'Two people need two members who can screen.'],
    ['SCREENING_CONFIG_FROZEN', 'Full text already has answers, so the step stays.'],
  ])('words a %s refusal', async (code, message) => {
    serve();
    server.use(http.put(POLICY_URL, () => fail(409, code)));
    const user = userEvent.setup();
    renderWho();

    await group(TA);
    await saveReady();
    await user.click(save());

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
  });

  it('works from the keyboard', async () => {
    const seen = serve();
    const user = userEvent.setup();
    renderWho();

    (await radio(TA, ONE)).focus();
    // The key stays down: Radix checks on the focus that follows, only while an arrow is held.
    await user.keyboard('{ArrowDown>}');
    await waitFor(async () => expect(await radio(TA, TWO)).toBeChecked());
    await user.keyboard('{/ArrowDown}');
    await saveReady();
    save().focus();
    await user.keyboard('{Enter}');

    await waitFor(() => expect(seen.saves).toEqual([expect.objectContaining({title_abstract: 'two_people'})]));
  });

  it('replaces the form on a 403', async () => {
    serve();
    server.use(http.put(POLICY_URL, () => fail(403, 'FORBIDDEN')));
    const user = userEvent.setup();
    renderWho();

    await group(TA);
    await saveReady();
    await user.click(save());

    expect(await screen.findByText('Only project managers can do this')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Save'})).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('shows the read error with a retry', async () => {
    let failed = true;
    serve();
    server.use(http.get(POLICY_URL, () => (failed ? fail(404, 'NOT_FOUND') : ok(NONE_STORED))));
    const user = userEvent.setup();
    renderWho();

    expect(await screen.findByText('Could not load who decides')).toBeInTheDocument();
    failed = false;
    await user.click(screen.getByRole('button', {name: 'Try again'}));

    expect(await group(TA)).toBeInTheDocument();
  });
});

describe('WhoDecidesRead', () => {
  const renderRead = (overrides: Partial<ScreeningConfigRead>) =>
    render(
      <WhoDecidesRead
        projectId="p1"
        config={{reviewer_count: null, full_text_reviewer_count: null, ...overrides} as ScreeningConfigRead}
      />,
    );
  const section = (name: string) => screen.getByRole('region', {name});

  it('says the stored choices with no control', () => {
    renderRead({
      reviewer_count: 2,
      full_text_reviewer_count: null,
      title_abstract_decides: 'two_people',
      full_text_decides: 'none',
    });

    expect(section(TA)).toHaveTextContent(TWO);
    expect(section(FT)).toHaveTextContent(NO_FT);
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('reads the counts where the new fields are missing', () => {
    renderRead({reviewer_count: 1, full_text_reviewer_count: 2});

    expect(section(TA)).toHaveTextContent(ONE);
    expect(section(FT)).toHaveTextContent(TWO);
  });

  it('says that nobody has chosen', () => {
    renderRead({});

    expect(screen.getByText('Nobody has chosen yet.')).toBeInTheDocument();
    expect(screen.queryByRole('region')).toBeNull();
  });
});
