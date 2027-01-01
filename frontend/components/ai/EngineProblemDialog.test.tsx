/** The one explanation of an AI that cannot run, over whatever page the person is on. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
const member = vi.hoisted(() => ({isManager: false, role: 'reviewer' as string | null, loading: false, reload: () => {}}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => member}));

import {EngineProblemDialog} from '@/components/ai/EngineProblemDialog';
import {closeEngineProblem, explainEngineProblem} from '@/stores/engineProblem';
import {server} from '@/test/mocks/server';

const MISSING = 'The AI needs a key from an AI company, such as OpenAI or Anthropic, which charges for use.';
const pair = {provider: 'openai', model: 'm', mode: 'fast', retired: false, source: 'project'};
const ENGINE = {default: {...pair, user_choice_allowed: true}, effective: {...pair, connection_id: null, connection_label: null}, source: 'project', catalog: [], availability: {openai: null}};
const ok = (data: unknown) => HttpResponse.json({ok: true, data});

function Page() {
  const {pathname, search, state} = useLocation();
  return <output data-testid="at">{`${pathname}${search} from ${(state as {returnTo?: string} | null)?.returnTo}`}</output>;
}

function open(code: string) {
  render(
    <MemoryRouter initialEntries={['/projects/p1/extraction/a1?section=methods']}>
      <QueryClientProvider client={new QueryClient({defaultOptions: {queries: {retry: false}}})}>
        <Page />
        <EngineProblemDialog />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  act(() => void explainEngineProblem(code, 'p1'));
}

beforeEach(() => {
  closeEngineProblem();
  Object.assign(member, {isManager: false, role: 'reviewer'});
  server.use(http.get('*/api/v1/projects/p1/llm-engine', () => ok(ENGINE)));
});

describe('EngineProblemDialog', () => {
  it('tells a reviewer what is missing and who can add it, and takes them there with the way back', async () => {
    open('MISSING_API_KEY');
    expect(await screen.findByRole('dialog', {name: 'The AI cannot run yet'})).toBeInTheDocument();
    expect(screen.getByText(MISSING)).toBeInTheDocument();
    expect(screen.getByText('Add a key of your own, or ask a manager to add one for the whole project.')).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'Add one for the project'})).toBeNull();
    await userEvent.click(screen.getByRole('link', {name: 'Add an AI key'}));
    expect(screen.getByTestId('at')).toHaveTextContent('/settings?tab=integrations from /projects/p1/extraction/a1?section=methods');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('a manager can add one for everybody', async () => {
    Object.assign(member, {isManager: true, role: 'manager'});
    open('MISSING_API_KEY');
    await userEvent.click(await screen.findByRole('link', {name: 'Add one for the project'}));
    expect(screen.getByTestId('at')).toHaveTextContent(
      '/projects/p1?tab=settings&section=ai-engine from /projects/p1/extraction/a1?section=methods',
    );
  });

  it('can be left to go on by hand', async () => {
    open('MISSING_API_KEY');
    await userEvent.click(await screen.findByRole('button', {name: 'Go on without AI'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByTestId('at')).toHaveTextContent('/projects/p1/extraction/a1?section=methods');
  });

  it("a retired engine that is the person's own choice is replaced by the project's", async () => {
    let cleared = false;
    server.use(
      http.get('*/api/v1/projects/p1/llm-engine', () => ok({...ENGINE, effective: {...ENGINE.effective, retired: true, source: 'user'}})),
      http.delete('*/api/v1/projects/p1/llm-engine/me', () => {
        cleared = true;
        return ok({cleared: true});
      }),
    );
    open('LLM_ENGINE_RETIRED');
    await userEvent.click(await screen.findByRole('button', {name: "Use the project's engine"}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(cleared).toBe(true);
  });

  it('stays closed for a failure of another kind', () => {
    open('RUN_BUSY');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
