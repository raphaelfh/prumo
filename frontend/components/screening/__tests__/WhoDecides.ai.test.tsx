/** Who decides: the tick that lets the AI read every record, and the consent Save gives with it. */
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
vi.mock('@/hooks/useProjectMemberRole', async () => (await import('@/test/helpers/memberRole')).memberRoleMock);

import {toast} from 'sonner';

import {config, records} from '@/components/screening/__tests__/screening.fixtures';
import {WhoDecides, WhoDecidesRead} from '@/components/screening/WhoDecides';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {OFFER, refused, serveAi} from '@/test/helpers/screeningAi';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';
import {server} from '@/test/mocks/server';

settleRequestsBetweenTests();

const POLICY_URL = '*/api/v1/projects/:projectId/screening/policy';
const TICK = 'AI also reads every article';
const ok = (data: unknown) => HttpResponse.json({ok: true, data});
const withAi = (match: boolean) =>
  config({can_manage: true, exclusion_reasons: ['Animal study'], ai: {title_abstract: {match}}} as Partial<ScreeningConfigRead>);

function show({cfg = withAi(false), match = false, shows = 'after', inclusion = ['Adults']} = {}) {
  const seen = {previews: [] as unknown[], saves: [] as unknown[], refuse: null as (() => Response) | null};
  const read = {
    title_abstract: {id: 'ta-1', decides: 'one_person', ai_match: match, match_shows: shows, line: null},
    full_text: {id: 'ft-1', decides: 'one_person', ai_match: false, line: null},
    reviewer_capable: 2,
    can_remove_full_text: true,
  };
  const nothing = {decided_stay: 0, reopen: 0, stop_waiting: 0};
  server.use(
    http.get(POLICY_URL, () => ok(read)),
    http.get('*/api/v1/projects/:projectId/screening/records', () =>
      ok({...records([]), inclusion_criteria: inclusion}),
    ),
    http.post(`${POLICY_URL}/preview`, async ({request}) => {
      seen.previews.push(await request.json());
      return ok({title_abstract: nothing, full_text: nothing, affected: 0, affected_titles: []});
    }),
    http.put(POLICY_URL, async ({request}) => {
      seen.saves.push(await request.json());
      return seen.refuse?.() ?? ok(read);
    }),
  );
  const client = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1?tab=screening']}>
        <WhoDecides projectId="p1" config={cfg} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return seen;
}
const tick = () => screen.findByRole('checkbox', {name: TICK});
const save = () => screen.getByRole('button', {name: 'Save'});

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
});

describe('the AI in Who decides', () => {
  it('shows records, model, key and limit before Save, and Save waits for them', async () => {
    const ai = serveAi();
    let release = () => {};
    const held = new Promise<void>((done) => {
      release = done;
    });
    server.use(
      http.get('*/api/v1/projects/:projectId/screening/ai/offer', async () => {
        await held;
        return ok(ai.offer);
      }),
    );
    const seen = show();
    const user = userEvent.setup();
    await user.click(await tick());
    expect(screen.getByText('Checking what the AI would read…')).toBeVisible();
    expect(save()).toHaveAttribute('aria-disabled', 'true');
    await user.click(save());
    expect(seen.saves).toEqual([]);

    release();
    expect(
      await screen.findByText(
        'The AI will read 1,648 articles with Claude Haiku 4.5, on your key. Price level of this model: $$.',
      ),
    ).toBeVisible();
    expect(screen.getByText('It may read up to 2,472 articles in all, new imports included.')).toBeVisible();
    expect(screen.getByText(/^You still read every article\./)).toBeVisible();
    await waitFor(() => expect(save()).toHaveAttribute('aria-disabled', 'false'));
    await user.click(save());
    await waitFor(() => expect(seen.saves).toHaveLength(1));
    expect(seen.saves[0]).toMatchObject({title_abstract: 'one_person', title_abstract_ai: {match: true, consent: OFFER}});
    // Nobody's answers move, so nothing is previewed.
    expect(seen.previews).toEqual([]);
  });

  it('a changed offer shows the new one and keeps the tick', async () => {
    serveAi();
    const seen = show();
    seen.refuse = () => refused('SCREENING_AI_OFFER_CHANGED', {offer: {...OFFER, records: 1650}});
    const user = userEvent.setup();
    await user.click(await tick());
    await screen.findByText(/^The AI will read 1,648 articles/);
    await user.click(save());
    expect(await screen.findByText(/^The AI will read 1,650 articles/)).toBeVisible();
    expect(await tick()).toBeChecked();
    expect(toast.error).toHaveBeenCalledWith('What the AI would read has changed. Check it and try again.');
    seen.refuse = null;
    await waitFor(() => expect(save()).toHaveAttribute('aria-disabled', 'false'));
    await user.click(save());
    await waitFor(() => expect(seen.saves).toHaveLength(2));
    expect(seen.saves[1]).toMatchObject({title_abstract_ai: {consent: {records: 1650}}});
  });

  it('without a criterion the tick is off and says why', async () => {
    const ai = serveAi();
    show({cfg: {...withAi(false), exclusion_reasons: []}, inclusion: []});
    const link = await screen.findByRole('link', {name: 'Include and exclude criteria'});
    expect(link).toHaveAttribute('href', '/projects/p1?tab=protocol&section=eligibility');
    expect(screen.getByText('Write at least one criterion first.')).toBeVisible();
    await userEvent.click(await tick());
    expect(await tick()).not.toBeChecked();
    expect(ai.asked).toEqual([]);
  });

  it('without a key says so, with the way to add one', async () => {
    const ai = serveAi();
    ai.refuseOffer = () => refused('MISSING_API_KEY');
    show();
    await userEvent.click(await tick());
    expect(await screen.findByText('The AI needs a key from an AI company, such as OpenAI or Anthropic, which charges for use.')).toBeVisible();
    expect(screen.getByRole('link', {name: 'Add an AI key'})).toHaveAttribute('href', '/settings?tab=integrations');
    expect(save()).toHaveAttribute('aria-disabled', 'true');
  });

  it('turned off, it is saved without a consent', async () => {
    const ai = serveAi();
    const seen = show({cfg: withAi(true), match: true});
    const user = userEvent.setup();
    expect(await tick()).toBeChecked();
    await user.click(await tick());
    await user.click(save());
    await waitFor(() => expect(seen.saves).toHaveLength(1));
    expect(seen.saves[0]).toMatchObject({title_abstract_ai: {match: false}});
    expect((seen.saves[0] as {title_abstract_ai: object}).title_abstract_ai).not.toHaveProperty('consent');
    expect(ai.asked).toEqual([]);
  });

  it('a change of who decides alone says nothing of the AI to the server', async () => {
    serveAi();
    const seen = show({cfg: withAi(true), match: true});
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole('radio', {name: /^Two people decide/}))[0]);
    await waitFor(() => expect(save()).toHaveAttribute('aria-disabled', 'false'));
    await user.click(save());
    await waitFor(() => expect(seen.saves).toHaveLength(1));
    expect(seen.saves[0]).not.toHaveProperty('title_abstract_ai');
  });

  it.each([[undefined], [null]])('with an old API nothing about AI is drawn or sent (%s)', async (aiField) => {
    const ai = serveAi();
    const seen = show({cfg: {...withAi(false), ai: aiField} as ScreeningConfigRead});
    const user = userEvent.setup();
    await user.click((await screen.findAllByRole('radio', {name: /^Two people decide/}))[0]);
    expect(screen.queryByText(/\bAI\b/)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
    await waitFor(() => expect(save()).toHaveAttribute('aria-disabled', 'false'));
    await user.click(save());
    await waitFor(() => expect(seen.saves).toHaveLength(1));
    expect(seen.saves[0]).not.toHaveProperty('title_abstract_ai');
    expect(ai.asked).toEqual([]);
  });

  it('who does not manage reads it as a sentence', () => {
    const {rerender} = render(<WhoDecidesRead projectId="p1" config={{...withAi(true), can_manage: false}} />);
    expect(screen.getByText(TICK)).toBeVisible();
    expect(screen.queryByRole('checkbox')).toBeNull();
    rerender(<WhoDecidesRead projectId="p1" config={{...withAi(false), can_manage: false}} />);
    expect(screen.queryByText(TICK)).toBeNull();
  });
});

describe('one person, AI first', () => {
  const FIRST = 'One person, AI first';
  const chosen = (match: boolean, shows: 'before' | 'after') =>
    ({...withAi(match), ai: {title_abstract: {match, shows}}, title_abstract_decides: 'one_person'}) as ScreeningConfigRead;
  const line = (name: string) => within(screen.getByRole('radiogroup', {name: 'Who decides: title and abstract'})).getByRole('radio', {name});
  const first = async () => {
    await screen.findByRole('radio', {name: FIRST});
    return line(FIRST);
  };
  const ONE_PERSON = 'One person decides';
  const TWO_PEOPLE = "Two people decide, without seeing each other's answers";

  it('stands between one person and two, at title and abstract only', async () => {
    serveAi();
    show({cfg: chosen(false, 'after')});
    await first();
    const names = screen.getAllByRole('radio').map((one) => document.querySelector(`label[for="${one.id}"]`)!.textContent);
    expect(names).toEqual([
      ONE_PERSON, FIRST, TWO_PEOPLE, ONE_PERSON, TWO_PEOPLE, 'No full-text step',
    ]);
  });

  it('choice and consent are saved together', async () => {
    serveAi();
    const seen = show({cfg: chosen(false, 'after')});
    const user = userEvent.setup();
    await user.click(await first());
    expect(screen.getByText(/^The AI reads each article first\. You then read it and answer every one\./)).toBeVisible();
    const offer = await screen.findByText(/^The AI will read 1,648 articles/);
    // Under its own line, before the next choice.
    expect(offer.compareDocumentPosition(line(TWO_PEOPLE)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(save()).toHaveAttribute('aria-disabled', 'false'));
    await user.click(save());
    await waitFor(() => expect(seen.saves).toHaveLength(1));
    expect(seen.saves[0]).toMatchObject({
      title_abstract: 'one_person',
      title_abstract_ai: {match: true, shows: 'before', consent: OFFER},
    });
    // Nobody's answers move.
    expect(seen.previews).toEqual([]);
  });

  it('the tick is hidden under AI first', async () => {
    serveAi();
    show({cfg: chosen(true, 'before'), match: true, shows: 'before'});
    expect(await first()).toBeChecked();
    expect(screen.queryByRole('checkbox', {name: TICK})).toBeNull();
    await userEvent.click(line(ONE_PERSON));
    expect(await tick()).toBeChecked();
  });

  it('with the AI already reading, there is nothing to agree to again', async () => {
    const ai = serveAi();
    const seen = show({cfg: chosen(true, 'after'), match: true, shows: 'after'});
    const user = userEvent.setup();
    await user.click(await first());
    expect(screen.getByText('The AI already reads these articles. This starts no new reading.')).toBeVisible();
    await user.click(save());
    await waitFor(() => expect(seen.saves).toHaveLength(1));
    expect(seen.saves[0]).toMatchObject({title_abstract_ai: {match: true, shows: 'before'}});
    expect((seen.saves[0] as {title_abstract_ai: object}).title_abstract_ai).not.toHaveProperty('consent');
    expect(ai.asked).toEqual([]);
  });

  it('given up for two people, the match comes after the answer', async () => {
    serveAi();
    const seen = show({cfg: chosen(true, 'before'), match: true, shows: 'before'});
    const user = userEvent.setup();
    await first();
    await user.click(line(TWO_PEOPLE));
    await waitFor(() => expect(save()).toHaveAttribute('aria-disabled', 'false'));
    await user.click(save());
    await waitFor(() => expect(seen.saves).toHaveLength(1));
    expect(seen.saves[0]).toMatchObject({title_abstract: 'two_people', title_abstract_ai: {match: true, shows: 'after'}});
  });

  it('without a criterion it is off and says why', async () => {
    serveAi();
    show({cfg: {...chosen(false, 'after'), exclusion_reasons: []}, inclusion: []});
    await waitFor(async () => expect(await first()).toBeDisabled());
    expect(await first()).toHaveAccessibleDescription('Write at least one criterion first.');
  });

  it('a server that does not know it is not offered it', async () => {
    serveAi();
    show();
    await tick();
    expect(screen.queryByRole('radio', {name: FIRST})).toBeNull();
  });

  it('a member reads the same words', () => {
    render(<WhoDecidesRead projectId="p1" config={chosen(true, 'before')} />);
    expect(screen.getByText(FIRST)).toBeVisible();
    expect(screen.getByText(/This counts as one person, not two\./)).toBeVisible();
    expect(screen.queryByText(TICK)).toBeNull();
  });
});
