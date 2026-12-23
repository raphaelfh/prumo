/** What is typed in the start box outlives the box: leaving the page, and the two views of it. */
import {screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {clearAllStartText} from '@/stores/protocolStartText';

import {box, mountDraft, typeIn} from './draftPage';

beforeEach(() => clearAllStartText());

describe('the start box text', () => {
  it('leaving and coming back keeps what was typed', async () => {
    const first = mountDraft();
    await typeIn('Do statins help?');
    first.unmount();
    mountDraft();
    expect(await box()).toHaveValue('Do statins help?');
  });

  it('switching between Document and Board keeps what was typed', async () => {
    mountDraft({path: '/projects/p1?tab=protocol&protocolTab=board'});
    await typeIn('Do statins help?');
    await userEvent.click(screen.getByRole('button', {name: 'toggle body'}));
    expect(screen.queryByLabelText('Your question or idea')).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'toggle body'}));
    expect(await box()).toHaveValue('Do statins help?');
  });
});
