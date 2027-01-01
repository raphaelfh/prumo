/**
 * Who may remove an entry, and what the browser says when they may not.
 *
 * The server decides; the browser only knows who added the entry. What matters
 * here is that a refusal is shown in the server's words and never guessed at:
 * "a colleague answered in it" would tell a blinded person what a colleague did.
 */
import {act, renderHook} from '@testing-library/react';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

// Same CI trap as useAddEntry.test: with no VITE_ env, importing the api
// client at module load calls `createClient('')` and throws.
vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: null}})}},
}));
const deleteEntries = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/api/client', () => ({deleteEntries}));
vi.mock('sonner', () => ({toast: {error: vi.fn(), success: vi.fn(), info: vi.fn()}}));

import {useRemoveEntries} from '@/hooks/extraction/useRemoveEntries';
import type {ExtractionEntityTypeWithFields, ExtractionInstance} from '@/types/extraction';

const instance = (id: string, created_by: string, parent_instance_id: string | null = null) =>
  ({id, label: id, created_by, parent_instance_id, entity_type_id: 'models'}) as ExtractionInstance;

const onRemoved = vi.fn(async () => {});
const stillThere = vi.fn();
const onRemoving = vi.fn(() => stillThere);
const hook = (isManager = false) => renderHook(() => useRemoveEntries({
  projectId: 'p1', articleId: 'a1', templateId: 't1',
  entityTypes: [{id: 'models', entry_label: 'model'}] as ExtractionEntityTypeWithFields[],
  instances: [instance('mine', 'me'), instance('child', 'somebody', 'mine'), instance('theirs', 'somebody')],
  values: {mine_f1: 'x', child_f2: {value: null, absent_reason: 'no_information'}, mine_f3: '', theirs_f1: 'y'},
  currentUserId: 'me', isManager, onRemoving, onRemoved,
})).result;

beforeEach(() => vi.clearAllMocks());

describe('useRemoveEntries', () => {
  it('asks before removing an entry this person added, and counts their answers in all of it', async () => {
    deleteEntries.mockResolvedValue({deleted: 1});
    const result = hook();
    act(() => result.current.askRemove('mine'));
    expect(result.current.dialog).toMatchObject({open: true, entryName: 'mine', entryLabel: 'model', ownAnswers: 2, othersToo: false});
    expect(deleteEntries).not.toHaveBeenCalled();
    await act(() => result.current.dialog.onConfirm());
    expect(deleteEntries).toHaveBeenCalledWith({projectId: 'p1', articleId: 'a1', templateId: 't1', instanceIds: ['mine']});
    expect(onRemoved).toHaveBeenCalled();
    // Told before the request: a read of the run may overtake its answer.
    expect(onRemoving).toHaveBeenCalledExactlyOnceWith(['mine']);
    expect(onRemoving.mock.invocationCallOrder[0]).toBeLessThan(deleteEntries.mock.invocationCallOrder[0]);
    expect(stillThere).not.toHaveBeenCalled();
    expect(result.current.dialog.open).toBe(false);
  });

  it('says who can remove an entry somebody else added, and offers no bulk removal', () => {
    const result = hook();
    act(() => result.current.askRemove('theirs'));
    expect(result.current.dialog.open).toBe(false);
    expect(toast.info).toHaveBeenCalledWith('Only a manager, or the person who added this, can remove it. Ask a manager to remove it.');
    expect(result.current.removeSelected).toBeUndefined();
  });

  it('keeps the question open with the server\'s words when it refuses', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    deleteEntries.mockRejectedValue(new Error('You cannot remove this entry. Ask a manager to remove it.'));
    const result = hook();
    act(() => result.current.askRemove('mine'));
    let said: string | null = null;
    await act(async () => { said = await result.current.dialog.onConfirm(); });
    expect(said).toBe('You cannot remove this entry. Ask a manager to remove it.');
    expect(result.current.dialog.open).toBe(true);
    expect(onRemoved).not.toHaveBeenCalled();
    expect(stillThere).toHaveBeenCalledOnce();
  });

  it('lets a manager remove any entry, one or several, and names a published one', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    deleteEntries.mockRejectedValue(new Error('pinned (extraction_published_states_instance_id_fkey)'));
    const result = hook(true);
    act(() => result.current.askRemove('theirs'));
    expect(result.current.dialog).toMatchObject({open: true, othersToo: true});
    await act(() => result.current.removeSelected!(['mine', 'theirs']));
    expect(toast.error).toHaveBeenCalledWith('This entry has a published answer, so it cannot be removed.');
  });
});
