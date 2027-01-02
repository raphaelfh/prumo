/** One press makes one project: named after the idea, which moves into it, with a note for its Protocol page. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook} from '@testing-library/react';
import type {ReactNode} from 'react';
import {MemoryRouter, useLocation, useNavigate} from 'react-router';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('@/services/projectsService', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/projectsService')>()),
  createProject: vi.fn(),
}));

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {confirmLeave} from '@/hooks/useLeaveGuard';
import {useCreateProject} from '@/hooks/useCreateProject';
import {projectsListKey} from '@/hooks/useProjectsQuery';
import {createProject} from '@/services/projectsService';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {clearAllStartText, keepStartText, NEW_PROJECT, NEW_PROJECT_NAME, startTextOf, takeArrival} from '@/stores/protocolStartText';

const IDEA = 'Do statins help?';
const CREATED = {ok: true, data: {projectId: 'new-1'}} as const;

function mount() {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const wrapper = ({children}: {children: ReactNode}) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/']}>
        {children}
        <LeaveGuardDialog />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const onCreated = vi.fn();
  const {result, unmount} = renderHook(
    () => {
      const location = useLocation();
      const navigate = useNavigate();
      return {...useCreateProject(onCreated), navigate, address: `${location.pathname}${location.search}`};
    },
    {wrapper},
  );
  const create = async (...args: Parameters<typeof result.current.create>) => {
    let creation: string | undefined;
    await act(async () => {
      creation = await result.current.create(...args);
    });
    return creation;
  };
  return {result, create, invalidate, onCreated, unmount};
}

function held<T>() {
  let release: (value: T) => void = () => {};
  const promise = new Promise<T>((resolve) => (release = resolve));
  return {promise, release};
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(createProject).mockResolvedValue(CREATED);
  clearAllStartText();
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
});

describe('creating a project', () => {
  it('draft: names it after the text, opens Protocol, and text and wish go with it', async () => {
    keepStartText(NEW_PROJECT, IDEA);
    const {result, create, onCreated} = mount();

    expect(await create({how: 'draft'})).toBe('protocolOpened');

    expect(createProject).toHaveBeenCalledWith(IDEA);
    expect(result.current.address).toBe('/projects/new-1?tab=protocol');
    expect(startTextOf('new-1')).toBe(IDEA);
    expect(startTextOf(NEW_PROJECT)).toBe('');
    expect(takeArrival('new-1', 'draft')).toBe(true);
    expect(toast.success).toHaveBeenCalled();
    expect(onCreated).toHaveBeenCalled();
    expect(result.current.isCreating).toBe(false);
  });

  it('by hand: the same, with its own wish', async () => {
    keepStartText(NEW_PROJECT, IDEA);
    const {result, create} = mount();

    expect(await create({how: 'hand'})).toBe('protocolOpened');

    expect(createProject).toHaveBeenCalledWith(IDEA);
    expect(result.current.address).toBe('/projects/new-1?tab=protocol');
    expect(startTextOf('new-1')).toBe(IDEA);
    expect(takeArrival('new-1', 'draft')).toBe(false);
    expect(takeArrival('new-1', 'hand')).toBe(true);
  });

  it('by hand with nothing typed: "Untitled review"', async () => {
    const {create} = mount();

    expect(await create({how: 'hand'})).toBe('protocolOpened');

    expect(createProject).toHaveBeenCalledWith('Untitled review');
    expect(takeArrival('new-1', 'hand')).toBe(true);
  });

  it('records: the given name, trimmed, and Articles; an idea typed before waits in the project and nothing starts', async () => {
    keepStartText(NEW_PROJECT, IDEA);
    const {result, create} = mount();

    expect(await create({how: 'records', name: '  My records  '})).toBe('created');

    expect(createProject).toHaveBeenCalledWith('My records');
    expect(result.current.address).toBe('/projects/new-1?tab=articles');
    expect(startTextOf('new-1')).toBe(IDEA);
    expect(startTextOf(NEW_PROJECT)).toBe('');
    expect(takeArrival('new-1', 'draft')).toBe(false);
    expect(takeArrival('new-1', 'hand')).toBe(false);
  });

  it('left before the answer: the project is made and keeps the text, and it answers "created" without going there', async () => {
    keepStartText(NEW_PROJECT, IDEA);
    const answer = held<typeof CREATED>();
    vi.mocked(createProject).mockReturnValue(answer.promise);
    const {result, invalidate, onCreated} = mount();
    let creation: Promise<string> | undefined;
    await act(async () => {
      creation = result.current.create({how: 'draft'});
    });
    await act(async () => result.current.navigate('/settings'));
    let outcome: string | undefined;
    await act(async () => {
      answer.release(CREATED);
      outcome = await creation;
    });

    expect(outcome).toBe('created');
    expect(result.current.address).toBe('/settings');
    expect(takeArrival('new-1', 'draft')).toBe(false);
    expect(startTextOf('new-1')).toBe(IDEA);
    expect(toast.success).toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({queryKey: projectsListKey('u1')});
    expect(onCreated).toHaveBeenCalled();
  });

  it('a second call before the landing creates nothing', async () => {
    keepStartText(NEW_PROJECT, IDEA);
    const {result, create, invalidate} = mount();
    const list = held<void>();
    invalidate.mockReturnValue(list.promise);
    let first: Promise<string> | undefined;
    await act(async () => {
      first = result.current.create({how: 'draft'});
    });
    expect(result.current.isCreating).toBe(true);

    expect(await create({how: 'draft'})).toBe('failed');
    expect(createProject).toHaveBeenCalledTimes(1);

    await act(async () => {
      list.release();
      await first;
    });
    expect(result.current.isCreating).toBe(false);
  });

  it('a failure keeps the text, says why, reloads the list and can be tried again', async () => {
    vi.mocked(createProject).mockResolvedValueOnce({ok: false, error: new Error('rpc failed')});
    keepStartText(NEW_PROJECT, IDEA);
    const {result, create, invalidate} = mount();

    expect(await create({how: 'draft'})).toBe('failed');

    expect(toast.error).toHaveBeenCalledWith('Error creating project: rpc failed');
    expect(startTextOf(NEW_PROJECT)).toBe(IDEA);
    expect(invalidate).toHaveBeenCalledWith({queryKey: projectsListKey('u1')});
    expect(result.current.address).toBe('/');
    expect(result.current.isCreating).toBe(false);
    expect(createProject).toHaveBeenCalledTimes(1);
    expect(await create({how: 'draft'})).toBe('protocolOpened');
  });

  it('a rejected create says so, releases both guards and can be tried again', async () => {
    vi.mocked(createProject).mockRejectedValueOnce(new Error('boom'));
    keepStartText(NEW_PROJECT, IDEA);
    const {result, create, onCreated} = mount();

    expect(await create({how: 'draft'})).toBe('failed');

    expect(toast.error).toHaveBeenCalledWith('Error creating project');
    expect(result.current.isCreating).toBe(false);
    expect(startTextOf(NEW_PROJECT)).toBe(IDEA);
    expect(onCreated).not.toHaveBeenCalled();
    expect(await create({how: 'draft'})).toBe('protocolOpened');
    expect(createProject).toHaveBeenCalledTimes(2);
  });

  it('unsaved edits: nothing is noted until the person leaves', async () => {
    keepStartText(NEW_PROJECT, IDEA);
    useLeaveGuardStore.setState({
      pages: [{stays: () => false, confirmed: () => {}, canSave: () => false, save: async () => 'saved', savesItself: () => false, savesAsItGoes: () => false}],
    });
    const {result, create} = mount();

    expect(await create({how: 'draft'})).toBe('created');

    expect(result.current.address).toBe('/');
    expect(takeArrival('new-1', 'draft')).toBe(false);
    expect(startTextOf('new-1')).toBe(IDEA);

    useLeaveGuardStore.setState({asker: document.body});
    act(() => confirmLeave());

    expect(result.current.address).toBe('/projects/new-1?tab=protocol');
    expect(takeArrival('new-1', 'draft')).toBe(true);
    expect(useLeaveGuardStore.getState().asker).toBeNull();
  });

  it.each(['before the answer', 'while the list reloads'])('the account changed %s: nothing moves and nothing opens', async (when) => {
    keepStartText(NEW_PROJECT, IDEA);
    const {result, invalidate, onCreated} = mount();
    const answer = held<typeof CREATED>();
    const list = held<void>();
    if (when === 'before the answer') vi.mocked(createProject).mockReturnValue(answer.promise);
    else invalidate.mockReturnValue(list.promise);
    let creation: Promise<string> | undefined;
    await act(async () => {
      creation = result.current.create({how: 'draft'});
    });

    clearAllStartText();
    keepStartText(NEW_PROJECT, 'Theirs');
    let outcome: string | undefined;
    await act(async () => {
      answer.release(CREATED);
      list.release();
      outcome = await creation;
    });

    expect(outcome).toBe('failed');
    expect(startTextOf(NEW_PROJECT)).toBe('Theirs');
    expect(startTextOf('new-1')).toBe('');
    expect(takeArrival('new-1', 'draft')).toBe(false);
    expect(result.current.address).toBe('/');
    expect(onCreated).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    if (when === 'before the answer') expect(toast.success).not.toHaveBeenCalled();
    expect(result.current.isCreating).toBe(false);
  });

  it.each([{how: 'draft'}, {how: 'hand'}, {how: 'records', name: 'My records'}] as const)(
    '$how: a success drops the typed name, a failure keeps it',
    async (request) => {
      vi.mocked(createProject).mockResolvedValueOnce({ok: false, error: new Error('rpc failed')});
      keepStartText(NEW_PROJECT, IDEA);
      keepStartText(NEW_PROJECT_NAME, 'My records');
      const {create} = mount();

      await create(request);
      expect(startTextOf(NEW_PROJECT_NAME)).toBe('My records');
      await create(request);

      expect(startTextOf(NEW_PROJECT_NAME)).toBe('');
    },
  );
});

describe('one creation at a time, whoever asks', () => {
  it('another instance says it is creating, and sends nothing', async () => {
    const answer = held<typeof CREATED>();
    vi.mocked(createProject).mockReturnValue(answer.promise);
    const one = mount();
    const other = mount();
    let first: Promise<string> | undefined;
    await act(async () => {
      first = one.result.current.create({how: 'hand'});
    });

    expect(other.result.current.isCreating).toBe(true);
    expect(await other.create({how: 'draft'})).toBe('failed');
    expect(createProject).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer.release(CREATED);
      await first;
    });
    expect(other.result.current.isCreating).toBe(false);
  });

  it('is released although the instance that started it is gone', async () => {
    const answer = held<typeof CREATED>();
    vi.mocked(createProject).mockReturnValue(answer.promise);
    const one = mount();
    let first: Promise<string> | undefined;
    await act(async () => {
      first = one.result.current.create({how: 'hand'});
    });
    one.unmount();
    const other = mount();
    expect(other.result.current.isCreating).toBe(true);

    await act(async () => {
      answer.release(CREATED);
      await first;
    });

    expect(other.result.current.isCreating).toBe(false);
  });

  it('does not hold the next account, and a late answer does not release theirs', async () => {
    const mine = held<typeof CREATED>();
    const theirs = held<typeof CREATED>();
    vi.mocked(createProject).mockReturnValueOnce(mine.promise).mockReturnValueOnce(theirs.promise);
    const {result} = mount();
    let first: Promise<string> | undefined;
    let second: Promise<string> | undefined;
    await act(async () => {
      first = result.current.create({how: 'hand'});
    });

    act(() => clearAllStartText());
    expect(result.current.isCreating).toBe(false);
    await act(async () => {
      second = result.current.create({how: 'hand'});
    });
    await act(async () => {
      mine.release(CREATED);
      await first;
    });

    expect(createProject).toHaveBeenCalledTimes(2);
    expect(result.current.isCreating).toBe(true);
    await act(async () => {
      theirs.release(CREATED);
      await second;
    });
    expect(result.current.isCreating).toBe(false);
  });
});
