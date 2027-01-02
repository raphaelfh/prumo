/**
 * New project asks what you want to find out. Three ways on: a draft, the empty document, or a name
 * only for people who already have records. The idea is held in the start-text store.
 */
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {useEffect, useRef, useState} from 'react';
import {MemoryRouter} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {AddProjectDialog} from '@/components/project/AddProjectDialog';
import type {Creation, NewProject} from '@/hooks/useCreateProject';
import {newProject} from '@/lib/copy/newProject';
import {protocolStart} from '@/lib/copy/protocolStart';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {clearAllStartText, keepStartText, NEW_PROJECT, NEW_PROJECT_NAME, startTextOf} from '@/stores/protocolStartText';

const onCreate = vi.fn<(request: NewProject) => Promise<Creation>>();
/** What the hook does from outside: it closes the dialog when the project exists. */
const host = {close: () => {}};

/** The dialog with its opener, and the hook's `isCreating` around `onCreate`. */
function Host() {
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  useEffect(() => {
    host.close = () => setOpen(false);
  }, []);
  const create = async (request: NewProject) => {
    setIsCreating(true);
    const creation = await onCreate(request);
    setIsCreating(false);
    return creation;
  };
  return (
    <MemoryRouter>
      <button ref={opener} type="button" onClick={() => setOpen(true)}>
        opener
      </button>
      <AddProjectDialog open={open} onOpenChange={setOpen} onCreate={create} isCreating={isCreating} opener={opener} />
      <LeaveGuardDialog />
    </MemoryRouter>
  );
}

async function open() {
  const user = userEvent.setup();
  render(<Host />);
  await user.click(screen.getByRole('button', {name: 'opener'}));
  await screen.findByRole('dialog');
  return user;
}

const reopen = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', {name: 'opener'}));
  await screen.findByRole('dialog');
};
const opener = () => screen.getByRole('button', {name: 'opener', hidden: true});
const idea = () => screen.getByRole<HTMLTextAreaElement>('textbox', {name: protocolStart.label});
const nameField = () => screen.getByRole<HTMLInputElement>('textbox', {name: newProject.nameLabel});
const button = (name: string) => screen.getByRole('button', {name});
const draft = () => button(protocolStart.draft);
const fill = () => button(protocolStart.fillMyself);
const records = () => button(newProject.records);
const paste = (field: HTMLElement, value: string) => fireEvent.change(field, {target: {value}});
const gone = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
/** Past Radix's deferred focus-on-close. */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const closingAsks = () => {
  const event = new Event('beforeunload', {cancelable: true});
  window.dispatchEvent(event);
  return event.defaultPrevented;
};
function held() {
  let release: (creation: Creation) => void = () => {};
  onCreate.mockReturnValue(new Promise((resolve) => (release = resolve)));
  return (creation: Creation) => act(async () => release(creation));
}

beforeEach(() => {
  vi.clearAllMocks();
  onCreate.mockResolvedValue('failed');
  clearAllStartText();
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
});

describe('the idea', () => {
  it('asks one question, says where the text goes, and offers three ways on', async () => {
    await open();
    const dialog = screen.getByRole('dialog', {name: protocolStart.title});

    expect(dialog).toHaveAccessibleDescription(newProject.hint);
    expect(within(dialog).getByText(protocolStart.textGoes)).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent || b.getAttribute('aria-label'))).toEqual([
      newProject.records,
      protocolStart.fillMyself,
      protocolStart.draft,
      'Close',
    ]);
    expect(within(dialog).queryByText(/description|project name|engine|model/i)).toBeNull();
    expect(within(dialog).queryByRole('link')).toBeNull();
    expect(idea()).not.toHaveAttribute('maxlength');
  });

  it('has the focus in the box, and Enter is a new line', async () => {
    const user = await open();

    expect(idea()).toHaveFocus();
    await user.keyboard('one{Enter}two');

    expect(idea()).toHaveValue('one\ntwo');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it.each(['', '  \n'])('nothing typed (%j): says so on the field and creates nothing', async (text) => {
    const user = await open();
    if (text) paste(idea(), text);

    await user.click(draft());

    expect(await screen.findByText(protocolStart.draftEmptyText)).toBeInTheDocument();
    expect(idea()).toHaveAttribute('aria-invalid', 'true');
    expect(idea()).toHaveAccessibleDescription(protocolStart.draftEmptyText);
    expect(idea()).toHaveFocus();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('Draft my protocol asks for a draft; the text is held for the project', async () => {
    const user = await open();

    await user.keyboard('Do statins help?');
    await user.click(draft());

    expect(onCreate).toHaveBeenCalledWith({how: 'draft'});
    expect(startTextOf(NEW_PROJECT)).toBe('Do statins help?');
  });

  it.each(['', 'x'.repeat(60_001)])('Fill it in myself works with any text (%#)', async (text) => {
    const user = await open();
    if (text) paste(idea(), text);

    await user.click(fill());

    expect(onCreate).toHaveBeenCalledWith({how: 'hand'});
  });

  it('over 60,000 characters: says the count, cuts nothing, and only the draft is off', async () => {
    await open();

    paste(idea(), 'x'.repeat(60_001));

    expect(await screen.findByText(/takes up to 60,000 characters. You have 60,001. Nothing was cut./)).toBeInTheDocument();
    expect(idea().value).toHaveLength(60_001);
    expect(idea()).toHaveAttribute('aria-invalid', 'true');
    expect(draft()).toBeDisabled();
    expect(fill()).toBeEnabled();
    expect(records()).toBeEnabled();
  });

  it('closed with Escape and opened again: the text is there', async () => {
    const user = await open();
    await user.keyboard('Do statins help?');

    await user.keyboard('{Escape}');
    await gone();
    await reopen(user);

    expect(idea()).toHaveValue('Do statins help?');
  });

  it('another account takes over the tab while it is open: the box is empty and the next key keeps only itself', async () => {
    const user = await open();
    await user.keyboard('Mine');

    act(() => clearAllStartText());
    await waitFor(() => expect(idea()).toHaveValue(''));
    await user.type(idea(), 'x');

    expect(startTextOf(NEW_PROJECT)).toBe('x');
  });

  it('follows a text kept from elsewhere', async () => {
    await open();

    act(() => keepStartText(NEW_PROJECT, 'From elsewhere'));

    expect(idea()).toHaveValue('From elsewhere');
  });

  it('emptying the box asks nothing on closing the tab', async () => {
    const user = await open();

    await user.keyboard('Do statins help?');
    expect(closingAsks()).toBe(true);
    await user.clear(idea());

    expect(closingAsks()).toBe(false);
  });
});

describe('with records', () => {
  const openRecords = async () => {
    const user = await open();
    await user.click(records());
    return user;
  };

  it('asks only for a name; Enter creates', async () => {
    const user = await openRecords();

    expect(screen.getByRole('dialog', {name: newProject.recordsTitle})).toHaveAccessibleDescription(newProject.recordsHint);
    expect(screen.getAllByRole('textbox')).toHaveLength(1);
    expect(nameField()).toHaveFocus();
    expect(nameField()).toHaveAttribute('placeholder', newProject.namePlaceholder);
    expect(nameField()).not.toHaveAttribute('maxlength');
    expect(onCreate).not.toHaveBeenCalled();

    await user.keyboard('  abc  {Enter}');

    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({how: 'records', name: 'abc'}));
  });

  it('Back keeps the idea and gives the box the focus', async () => {
    const user = await open();
    await user.keyboard('Do statins help?');
    await user.click(records());

    await user.click(button('Back'));

    expect(idea()).toHaveValue('Do statins help?');
    expect(idea()).toHaveFocus();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('opened again, it starts at the idea', async () => {
    const user = await openRecords();

    await user.keyboard('{Escape}');
    await gone();
    await reopen(user);

    expect(idea()).toHaveFocus();
  });

  it.each(['', 'ab', '  ab  '])('a name of %j is too short', async (name) => {
    const user = await openRecords();
    if (name) paste(nameField(), name);

    await user.click(button(newProject.create));

    expect(await screen.findByText(newProject.nameTooShort)).toBeInTheDocument();
    expect(nameField()).toHaveAttribute('aria-invalid', 'true');
    expect(onCreate).not.toHaveBeenCalled();
  });

  it('clears the message and creates once the name becomes valid', async () => {
    const user = await openRecords();
    await user.keyboard('ab{Enter}');
    expect(await screen.findByText(newProject.nameTooShort)).toBeInTheDocument();

    await user.type(nameField(), 'c');

    await waitFor(() => expect(screen.queryByText(newProject.nameTooShort)).toBeNull());
    await user.click(button(newProject.create));
    await waitFor(() => expect(onCreate).toHaveBeenCalledWith({how: 'records', name: 'abc'}));
    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it('a pasted name of 101 characters stays whole, shows the count and does not submit', async () => {
    const user = await openRecords();

    await user.paste('x'.repeat(101));
    await user.click(button(newProject.create));

    expect(await screen.findByText('The name holds up to 100 characters. You have 101.')).toBeInTheDocument();
    expect(nameField().value).toHaveLength(101);
    expect(onCreate).not.toHaveBeenCalled();
  });
});

describe('the typed name is kept', () => {
  const typeName = async () => {
    const user = await open();
    await user.click(records());
    await user.keyboard('My records');
    return user;
  };

  it('through Back and forward again', async () => {
    const user = await typeName();

    await user.click(button('Back'));
    await user.click(records());

    expect(nameField()).toHaveValue('My records');
  });

  it('through Escape and a new opening, which starts at the idea', async () => {
    const user = await typeName();

    await user.keyboard('{Escape}');
    await gone();
    await reopen(user);
    expect(idea()).toHaveValue('');
    await user.click(records());

    expect(nameField()).toHaveValue('My records');
  });

  it('and it is asked about on closing the tab, until the field is emptied', async () => {
    const user = await typeName();
    expect(closingAsks()).toBe(true);

    await user.clear(nameField());

    expect(closingAsks()).toBe(false);
  });

  it('but not for the next account: the open field empties and the next key keeps only itself', async () => {
    const user = await typeName();

    act(() => clearAllStartText());
    await waitFor(() => expect(nameField()).toHaveValue(''));
    await user.type(nameField(), 'x');

    expect(startTextOf(NEW_PROJECT_NAME)).toBe('x');
  });

  it('a name of only invisible characters is too short', async () => {
    const user = await open();
    await user.click(records());
    paste(nameField(), '\u200B\u2060\u00AD\uFEFF\u202E');

    await user.click(button(newProject.create));

    expect(await screen.findByText(newProject.nameTooShort)).toBeInTheDocument();
    expect(onCreate).not.toHaveBeenCalled();
  });
});

describe('creating', () => {
  const start = async (step: string) => {
    const release = held();
    const user = await open();
    if (step === 'records') await user.click(records());
    const field = step === 'records' ? nameField() : idea();
    await user.keyboard('Do statins help?');
    await user.click(step === 'records' ? button(newProject.create) : draft());
    await waitFor(() => expect(onCreate).toHaveBeenCalled());
    return {user, field, release};
  };

  it.each(['idea', 'records'])('%s: buttons off, text readable and unchanged, and it says so', async (step) => {
    const {user, field} = await start(step);
    const names = step === 'records' ? ['Back', newProject.create] : [newProject.records, protocolStart.fillMyself, protocolStart.draft];

    for (const name of names) expect(button(name)).toBeDisabled();
    expect(field).toHaveAttribute('readonly');
    expect(field).toBeEnabled();
    await user.type(field, 'more');
    expect(field).toHaveValue('Do statins help?');
    expect(screen.getByRole('status')).toHaveTextContent(newProject.creating);
    expect(button('Close')).toBeEnabled();
  });

  it.each(['idea', 'records'])('%s: the focus is on the field, not on a button that turned off', async (step) => {
    const {field} = await start(step);

    await waitFor(() => expect(field).toHaveFocus());
  });

  it('Enter in the name while creating sends nothing more', async () => {
    const {user, field} = await start('records');

    await user.type(field, '{Enter}');

    expect(onCreate).toHaveBeenCalledTimes(1);
  });

  it.each(['idea', 'records'])('%s: a failure leaves the dialog, the text and the focus', async (step) => {
    const {field, release} = await start(step);

    await release('failed');

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(field).toHaveValue('Do statins help?');
    await waitFor(() => expect(field).toHaveFocus());
    expect(field).not.toHaveAttribute('readonly');
    expect(screen.getByRole('status')).toHaveTextContent('');
  });
});

describe('the focus when it closes', () => {
  it.each([
    {how: 'Escape', close: (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')},
    {how: 'the X', close: (user: ReturnType<typeof userEvent.setup>) => user.click(button('Close'))},
    {
      how: 'a click outside',
      close: (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('dialog').previousElementSibling!),
    },
  ])('$how: the button that opened it', async ({close}) => {
    const user = await open();

    await close(user);

    await gone();
    await waitFor(() => expect(opener()).toHaveFocus());
  });

  /** Creates the way the hook does: closes, then answers. */
  const createAnd = async (creation: Creation) => {
    onCreate.mockImplementation(async () => {
      host.close();
      return creation;
    });
    const user = await open();
    await user.click(fill());
    await gone();
    await settle();
    return user;
  };

  it("'protocolOpened': not that button", async () => {
    await createAnd('protocolOpened');

    expect(document.body).toHaveFocus();
  });

  it("'created': that button", async () => {
    await createAnd('created');

    expect(opener()).toHaveFocus();
  });

  it('created while the question about unsaved edits is open: the question keeps it, then the button', async () => {
    onCreate.mockImplementation(async () => {
      host.close();
      const edited = {stays: () => false, confirmed: () => {}, canSave: () => false, save: async () => 'saved' as const, savesItself: () => false, savesAsItGoes: () => false};
      useLeaveGuardStore.setState({
        waiting: {run: () => {}, to: null, pages: [edited], canSave: false, saving: false, quiet: false, endsSession: false, refused: []},
        asker: document.body,
      });
      return 'created';
    });
    const user = await open();

    await user.click(fill());

    const question = await screen.findByRole('alertdialog');
    await settle();
    expect(question).toContainElement(document.activeElement as HTMLElement);
    expect(useLeaveGuardStore.getState().asker).toBe(opener());
  });

  it('closed with Escape while creating, then opened and closed again: that button', async () => {
    const release = held();
    const user = await open();
    await user.click(fill());
    await user.keyboard('{Escape}');
    await gone();
    await release('protocolOpened');

    await reopen(user);
    await user.keyboard('{Escape}');

    await gone();
    await waitFor(() => expect(opener()).toHaveFocus());
  });
});
