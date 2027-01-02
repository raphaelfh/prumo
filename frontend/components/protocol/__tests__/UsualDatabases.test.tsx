/** The usual databases, one click each, in the document and in the panel of the Search view. */
import {act, fireEvent, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {DATABASES, mountStrategy} from '@/components/protocol/__tests__/strategyPage';
import {fieldId, PLAN_PREFIX} from '@/lib/protocol/fields';
import {protocolReadWith, readBeforeQueries} from '@/test/helpers/protocolFixtures';

const PUBMED = 'MEDLINE (via PubMed)';
const CENTRAL = 'Cochrane Central Register of Controlled Trials (CENTRAL)';
const group = () => screen.queryByRole('group', {name: 'Usual for this type of review'});
const chips = () => within(group() as HTMLElement).getAllByRole('button').map((button) => button.textContent);
const press = (name: string) => userEvent.click(within(group() as HTMLElement).getByRole('button', {name}));

describe('UsualDatabases', () => {
  it('offers the missing ones of the type on screen, and says where trial registers go', async () => {
    const {doc} = mountStrategy({values: {review_type: 'interventional', [DATABASES]: ['Embase']}});
    expect(chips()).toEqual([PUBMED, CENTRAL, 'Add all']);
    expect(screen.getByText('Trial registers go in Other sources')).toBeInTheDocument();
    act(() => doc().form.setValue('review_type', 'qualitative'));
    expect(chips()).toEqual([PUBMED, 'CINAHL', 'APA PsycInfo', 'Add all']);
    expect(screen.queryByText('Trial registers go in Other sources')).toBeNull();
  });

  it('one click adds one; the focus goes to the next chip, then to the box, and each addition is announced', async () => {
    const {edits} = mountStrategy();
    await press(PUBMED);
    expect(edits()).toEqual({[DATABASES]: [PUBMED]});
    expect(screen.getByRole('button', {name: 'Embase'})).toHaveFocus();
    expect(screen.getByText(`Added to Databases: ${PUBMED}`).closest('[aria-live="polite"]')).not.toBeNull();
    await press('Scopus');
    expect(screen.getByRole('button', {name: 'Embase'})).toHaveFocus();
    await press('Embase');
    expect(group()).toBeNull();
    expect(screen.getByText('Added to Databases: Embase')).toBeInTheDocument();
    expect(document.getElementById(fieldId(DATABASES))).toHaveFocus();
  });

  it('"Add all" adds the rest and never one that is there under another spelling', async () => {
    const {edits} = mountStrategy({values: {[DATABASES]: ['MEDLINE (PubMed)', 'CINAHL']}});
    await press('Add all');
    expect(edits()).toEqual({[DATABASES]: ['MEDLINE (PubMed)', 'CINAHL', 'Embase', 'Scopus']});
    expect(group()).toBeNull();
    expect(document.getElementById(fieldId(DATABASES))).toHaveFocus();
  });

  it('a name half typed in the box is kept as a row', async () => {
    const {edits} = mountStrategy();
    await userEvent.type(document.getElementById(fieldId(DATABASES)) as HTMLElement, 'ERIC');
    await press('Embase');
    expect(edits()).toEqual({[DATABASES]: ['ERIC', 'Embase']});
  });

  it('nothing when all are there, and nothing for a reader', () => {
    mountStrategy({values: {[DATABASES]: ['PubMed', 'embase.com', 'SCOPUS']}}).unmount();
    expect(group()).toBeNull();
    mountStrategy({over: {can_edit: false}});
    expect(group()).toBeNull();
  });

  it('the panel of the Search view has them, and its own box takes the focus', async () => {
    mountStrategy({idPrefix: PLAN_PREFIX});
    await press('Add all');
    expect(document.getElementById(fieldId(DATABASES, PLAN_PREFIX))).toHaveFocus();
  });

  it('an API without the queries by database has them too, as they write only the list', async () => {
    const {edits} = mountStrategy({read: readBeforeQueries(protocolReadWith({}))});
    await press('Embase');
    expect(edits()).toEqual({[DATABASES]: ['Embase']});
  });

  it('from a chip in the middle the focus goes to the next one', async () => {
    mountStrategy();
    await press('Embase');
    expect(screen.getByRole('button', {name: 'Scopus'})).toHaveFocus();
  });

  it('the same name added twice is announced twice', async () => {
    mountStrategy();
    await press('Embase');
    const first = screen.getByText('Added to Databases: Embase');
    await userEvent.click(screen.getByRole('button', {name: 'Remove'}));
    await press('Embase');
    const second = screen.getByText('Added to Databases: Embase');
    expect(second).not.toBe(first);
  });

  it('a key held down adds one: its repeats do nothing, and Tab still moves', () => {
    mountStrategy();
    const chip = screen.getByRole('button', {name: 'Embase'});
    // False: the browser makes no click of it.
    for (const key of ['Enter', ' ']) {
      expect(fireEvent.keyDown(chip, {key, repeat: true})).toBe(false);
      expect(fireEvent.keyDown(screen.getByRole('button', {name: 'Add all'}), {key, repeat: true})).toBe(false);
      expect(fireEvent.keyDown(chip, {key})).toBe(true);
    }
    expect(fireEvent.keyDown(chip, {key: 'Tab', repeat: true})).toBe(true);
  });

  const allAre = (off: boolean) => {
    for (const one of within(group() as HTMLElement).getAllByRole('button')) expect(one).toHaveAttribute('aria-disabled', String(off));
  };

  it('a draft runs: off, with the reason, and a press adds nothing', async () => {
    const {edits, setDrafting} = mountStrategy({drafting: true});
    allAre(true);
    expect(screen.getByRole('button', {name: 'Embase'})).toHaveAccessibleDescription('Wait for the AI draft to end.');
    await press('Embase');
    await press('Add all');
    expect(edits()).toEqual({});
    setDrafting(false);
    allAre(false);
    expect(screen.getByRole('button', {name: 'Embase'})).not.toHaveAttribute('aria-describedby');
  });

  it('a clash waits: off, with the reason', async () => {
    const {save, fake} = mountStrategy({values: {search_strategy: 'a'}});
    fireEvent.change(document.getElementById(fieldId('search_strategy')) as HTMLElement, {target: {value: 'mine'}});
    fake.externalWrite({search_strategy: 'theirs'});
    expect(await save()).toBe('clash');
    allAre(true);
    expect(screen.getByRole('button', {name: 'Add all'})).toHaveAccessibleDescription('Choose between the versions of the protocol first.');
  });

  it('a save runs: off until it ends', async () => {
    const {doc} = mountStrategy();
    fireEvent.change(document.getElementById(fieldId('search_strategy')) as HTMLElement, {target: {value: 'mine'}});
    let saving: Promise<unknown> = Promise.resolve();
    act(() => {
      saving = doc().save('');
    });
    allAre(true);
    await act(async () => void (await saving));
    allAre(false);
  });
});
