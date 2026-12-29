/**
 * The Export menu of the protocol header: what it holds, the Word download with its question,
 * progress and failure, and what More actions keeps once Copy and Export have left it.
 */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));
vi.mock('@/lib/download', () => ({triggerDownload: vi.fn()}));

import {toast} from 'sonner';

import {triggerDownload} from '@/lib/download';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {isShown} from '@/lib/isShown';
import {previousRead, protocolReadWith} from '@/test/helpers/protocolFixtures';
import {closed, hideFolded, mount, mountMarked, ROUTE, slot, versions, wordsFrom, written} from '@/test/helpers/protocolPage';
import {server} from '@/test/mocks/server';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const exportButton = () => slot().getByRole('button', {name: 'Export'});
const more = () => slot().getByRole('button', {name: 'More actions'});
const names = () => screen.getAllByRole('menuitem').map((item) => item.textContent);
const openExport = async () => {
  await userEvent.click(exportButton());
  await screen.findByRole('menu');
};
const choose = async (name: string) => {
  await openExport();
  await userEvent.click(screen.getByRole('menuitem', {name}));
};
const alert = () => screen.getByRole('alertdialog');
const findAlert = () => screen.findByRole('alertdialog');
/**
 * Past the focus moves that a closing menu or dialog runs on a timeout, and past the effects by which a
 * dialog just opened over another becomes the one that Escape closes.
 */
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const type = (label: string, value: string) => userEvent.type(screen.getByLabelText(label), value);
const downloads = () => vi.mocked(triggerDownload).mock.calls;

const file = () =>
  new HttpResponse(new Uint8Array([80, 75, 3, 4]), {
    headers: {'Content-Type': DOCX, 'Content-Disposition': 'attachment; filename="protocol-v3.docx"'},
  });
const refusal = (status: number, code: string) =>
  HttpResponse.json({ok: false, error: {code, message: 'server says boom'}}, {status});

/** The Word route. Returns how many times it has been asked. */
function word(answer: () => Response | Promise<Response> = file) {
  let calls = 0;
  server.use(
    http.get(`${ROUTE}/word`, () => {
      calls += 1;
      return answer();
    }),
  );
  return () => calls;
}

beforeEach(() => vi.clearAllMocks());

describe('the Export menu', () => {
  it('holds Word, Copy for PROSPERO and Export .md, in that order', async () => {
    hideFolded();
    const user = userEvent.setup();
    await mount();
    await type('Title', ' typed');
    await openExport();
    expect(names()).toEqual(['Download Word', 'Copy for PROSPERO', 'Export .md']);
    await user.keyboard('{Escape}');
    await user.click(more());
    await screen.findByRole('menu');
    expect(screen.queryByRole('menuitem', {name: /PROSPERO|\.md|Word/})).toBeNull();
    await user.keyboard('{Escape}');

    await choose('Copy for PROSPERO');
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith('PROSPERO protocol copied to clipboard'));
    expect(await navigator.clipboard.readText()).toContain('typed');

    await choose('Export .md');
    const [blob, filename] = downloads()[0];
    expect(filename).toBe('heart-study-prospero-protocol.md');
    expect(await blob.text()).toContain('typed');
    expect(toast.success).toHaveBeenCalledWith('PROSPERO protocol exported');
  });

  it.each([
    ['Heart study', 'heart-study-protocol-v3.docx'],
    ['心脏研究', 'protocol-v3.docx'],
  ])('downloads the file with the project in its name: %s', async (projectName, expected) => {
    word();
    await mount({projectName});
    await choose('Download Word');
    await waitFor(() => expect(downloads()).toHaveLength(1));
    expect(downloads()[0][1]).toBe(expected);
    expect(downloads()[0][0].size).toBe(4);
    expect(toast.success).toHaveBeenCalledWith('Word file downloaded');
  });

  it('unsaved edits: says so first; Cancel asks for nothing; going on downloads', async () => {
    const calls = word();
    await mount();
    await type('Title', ' typed');
    await choose('Download Word');
    expect(within(await findAlert()).getByText('You have unsaved edits')).toBeInTheDocument();
    expect(alert()).toHaveTextContent(
      'The Word file holds the saved protocol. Your unsaved edits will not be in it. To include them, save first.',
    );
    await waitFor(() => expect(within(alert()).getByRole('button', {name: 'Cancel'})).toHaveFocus());
    await userEvent.click(within(alert()).getByRole('button', {name: 'Cancel'}));
    await closed();
    await settle();
    expect(calls()).toBe(0);

    await choose('Download Word');
    await userEvent.click(within(await findAlert()).getByRole('button', {name: 'Download the saved text'}));
    await waitFor(() => expect(downloads()).toHaveLength(1));
    expect(calls()).toBe(1);
    await closed();
    await waitFor(() => expect(exportButton()).toHaveFocus());
  });

  it('while preparing: said aloud, the item is off, one request for two presses', async () => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const calls = word(async () => {
      await held;
      return file();
    });
    await mount();
    expect(exportButton().querySelector('svg')).not.toHaveClass('animate-spin');
    await choose('Download Word');
    expect(await screen.findByText('Preparing the Word file')).toHaveAttribute('role', 'status');
    expect(exportButton().querySelector('svg')).toHaveClass('animate-spin');
    await openExport();
    const item = screen.getByRole('menuitem', {name: 'Download Word'});
    expect(item).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(item);
    await userEvent.keyboard('{Escape}');
    // The rest of the page works.
    await type('Title', ' meanwhile');
    release();
    await waitFor(() => expect(downloads()).toHaveLength(1));
    expect(calls()).toBe(1);
    expect(screen.queryByText('Preparing the Word file')).toBeNull();
  });

  it.each([
    ['500', () => refusal(500, 'INTERNAL_ERROR')],
    ['no network', () => HttpResponse.error()],
    ['429', () => refusal(429, 'RATE_LIMITED')],
    ['404 from an API rolled back', () => refusal(404, 'NOT_FOUND')],
  ])('failed (%s): a dialog with Try again, and trying again works', async (_name, answer) => {
    word(answer);
    await mount();
    await choose('Download Word');
    const dialog = await findAlert();
    expect(dialog).toHaveTextContent('The Word file was not made');
    expect(dialog).toHaveTextContent('Your protocol has not changed. Try again in a moment.');
    expect(dialog).not.toHaveTextContent('server says boom');
    expect(downloads()).toHaveLength(0);

    const calls = word();
    await userEvent.click(within(dialog).getByRole('button', {name: 'Try again'}));
    await waitFor(() => expect(downloads()).toHaveLength(1));
    expect(calls()).toBe(1);
    await closed();
  });

  /** The Word route held until `release` is called. */
  function heldWord(answer: () => Response) {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    word(async () => {
      await held;
      return answer();
    });
    return () => release();
  }
  const failing = () => refusal(500, 'INTERNAL_ERROR');

  it('a failure that arrives while the person types is not dismissed by Space, and the text has the focus again', async () => {
    const release = heldWord(failing);
    await mount();
    await choose('Download Word');
    const title = screen.getByLabelText('Title');
    await userEvent.click(title);
    release();
    const dialog = await findAlert();
    await settle();
    expect(dialog).toHaveFocus();
    await userEvent.keyboard(' {Enter}');
    await settle();
    expect(alert()).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', {name: 'Close'}));
    await closed();
    await waitFor(() => expect(title).toHaveFocus());
  });

  /** A download that failed while the person typed in Title, then Try again. */
  async function retryOverEdits() {
    const release = heldWord(failing);
    await mount();
    await choose('Download Word');
    const title = screen.getByLabelText('Title');
    await userEvent.type(title, ' typed');
    release();
    const node = await findAlert();
    await settle();
    const calls = word();
    await userEvent.click(within(node).getByRole('button', {name: 'Try again'}));
    await settle();
    return {calls, node, title};
  }

  it('Try again over edits typed meanwhile asks first, in the same dialog, with the focus on Cancel', async () => {
    const {calls, node, title} = await retryOverEdits();
    expect(alert()).toBe(node);
    expect(node).toHaveTextContent('You have unsaved edits');
    expect(calls()).toBe(0);
    const cancel = within(node).getByRole('button', {name: 'Cancel'});
    expect(cancel).toHaveFocus();
    await userEvent.click(cancel);
    await closed();
    await waitFor(() => expect(title).toHaveFocus());
    expect(calls()).toBe(0);
  });

  it('Try again over edits typed meanwhile: going on asks for the file once', async () => {
    const {calls, node} = await retryOverEdits();
    await userEvent.click(within(node).getByRole('button', {name: 'Download the saved text'}));
    await waitFor(() => expect(downloads()).toHaveLength(1));
    await closed();
    expect(calls()).toBe(1);
  });

  it('a double click on Try again over edits stops at the question', async () => {
    const release = heldWord(failing);
    await mount();
    await choose('Download Word');
    await type('Title', ' typed');
    release();
    const node = await findAlert();
    await settle();
    const calls = word();
    await userEvent.dblClick(within(node).getByRole('button', {name: 'Try again'}));
    await settle();
    expect(alert()).toBe(node);
    expect(node).toHaveTextContent('You have unsaved edits');
    expect(calls()).toBe(0);
    // By keyboard, one press.
    within(node).getByRole('button', {name: 'Download the saved text'}).focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(downloads()).toHaveLength(1));
    expect(calls()).toBe(1);
  });

  it('Try again pressed while the closed dialog fades does nothing', async () => {
    const exit = exitAnimation();
    const release = heldWord(failing);
    await mount();
    await choose('Download Word');
    await type('Title', ' typed');
    release();
    const node = await findAlert();
    await settle();
    const calls = word();
    const retry = within(node).getByRole('button', {name: 'Try again'});
    await userEvent.click(within(node).getByRole('button', {name: 'Close'}));
    expect(node).toHaveAttribute('data-state', 'closed');
    // The pointer is already on its way: the fading content still takes the press.
    fireEvent.click(retry);
    await settle();
    expect(node).toHaveAttribute('data-state', 'closed');
    expect(calls()).toBe(0);
    exit.fading = false;
  });

  it('a failure over an open dialog gives the focus back inside it', async () => {
    const release = heldWord(failing);
    await mount();
    await choose('Download Word');
    await userEvent.click(versions());
    const beneath = await screen.findByRole('dialog', {name: 'Versions'});
    await settle();
    const before = document.activeElement;
    expect(beneath).toContainElement(before as HTMLElement);
    release();
    await findAlert();
    await settle();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await settle();
    expect(beneath).toContainElement(document.activeElement as HTMLElement);
  });

  it('the line that says it is preparing is not hidden from a screen reader by an open menu or dialog', async () => {
    const release = heldWord(file);
    await mount();
    await choose('Download Word');
    const line = await screen.findByText('Preparing the Word file', {ignore: false});
    expect(line).toHaveAttribute('aria-live', 'polite');
    expect(line).toHaveAttribute('role', 'status');
    await openExport();
    expect(line.closest('[aria-hidden="true"]')).toBeNull();
    await userEvent.keyboard('{Escape}');
    await userEvent.click(versions());
    await screen.findByRole('dialog', {name: 'Versions'});
    expect(line.closest('[aria-hidden="true"]')).toBeNull();
    release();
    await waitFor(() => expect(downloads()).toHaveLength(1));
  });

  it('a control that appears in the bar under an open dialog is hidden with it, and the line is not', async () => {
    const release = heldWord(file);
    const view = await mount();
    await choose('Download Word');
    const line = await screen.findByText('Preparing the Word file', {ignore: false});
    await userEvent.click(versions());
    await screen.findByRole('dialog', {name: 'Versions'});
    view.fake.externalMark('final');
    await view.reread();
    await waitFor(() => expect(document.getElementById('protocol-final-label')).not.toBeNull());
    expect(document.getElementById('protocol-final-label')!.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(line.closest('[aria-hidden="true"]')).toBeNull();
    release();
    await waitFor(() => expect(downloads()).toHaveLength(1));
  });

  /**
   * The dialog's exit animation, which jsdom has none of: while `fading`, Radix keeps a closed
   * dialog's content mounted, so the next failure reopens that same node.
   */
  function exitAnimation() {
    const state = {fading: true};
    const real = window.getComputedStyle.bind(window);
    const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = real(element, pseudo);
      if (element.getAttribute('role') !== 'alertdialog') return style;
      return new Proxy(style, {
        get: (target, key) => {
          if (key === 'animationName') {
            if (!state.fading) return 'none';
            return element.getAttribute('data-state') === 'closed' ? 'exit' : 'enter';
          }
          const value = Reflect.get(target, key);
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    });
    onTestFinished(() => spy.mockRestore());
    return state;
  }

  /** The failure is back in the same content node: it has the focus, and a stray key asks nothing. */
  async function expectFailureAgain(node: HTMLElement, calls: () => number, asked: number) {
    await waitFor(() => expect(calls()).toBe(asked));
    await settle();
    expect(alert()).toBe(node);
    expect(node).toHaveFocus();
    await userEvent.keyboard(' {Enter}');
    await settle();
    expect(calls()).toBe(asked);
  }

  it('a failure that returns while the dialog fades after Try again takes the focus, and keeps the first place', async () => {
    const exit = exitAnimation();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    const calls = word(async () => {
      if (first) {
        first = false;
        await held;
      }
      return failing();
    });
    await mount();
    await choose('Download Word');
    const title = screen.getByLabelText('Title');
    await userEvent.click(title);
    release();
    const node = await findAlert();
    await settle();
    await userEvent.click(within(node).getByRole('button', {name: 'Try again'}));
    await expectFailureAgain(node, calls, 2);
    exit.fading = false;
    await userEvent.click(within(node).getByRole('button', {name: 'Close'}));
    await closed();
    await waitFor(() => expect(title).toHaveFocus());
  });

  it('a failure that returns while the question fades takes the focus, and closes to Export', async () => {
    const exit = exitAnimation();
    const calls = word(failing);
    await mount();
    await type('Title', ' typed');
    await choose('Download Word');
    const node = await findAlert();
    await userEvent.click(within(node).getByRole('button', {name: 'Download the saved text'}));
    await expectFailureAgain(node, calls, 1);
    exit.fading = false;
    await userEvent.click(within(node).getByRole('button', {name: 'Close'}));
    await closed();
    await waitFor(() => expect(exportButton()).toHaveFocus());
  });

  it('a remembered control that is off by then passes the focus to Export', async () => {
    const release = heldWord(failing);
    await mount();
    await choose('Download Word');
    const title = screen.getByLabelText<HTMLInputElement>('Title');
    await userEvent.click(title);
    release();
    const dialog = await findAlert();
    title.disabled = true;
    await userEvent.click(within(dialog).getByRole('button', {name: 'Close'}));
    await closed();
    await waitFor(() => expect(exportButton()).toHaveFocus());
  });

  it('a remembered control that is off gives way to the dialog still open', async () => {
    const release = heldWord(failing);
    await mount();
    await choose('Download Word');
    await userEvent.click(versions());
    const beneath = await screen.findByRole('dialog', {name: 'Versions'});
    await settle();
    const before = document.activeElement as HTMLButtonElement;
    expect(beneath).toContainElement(before);
    expect(before).not.toBe(beneath);
    release();
    await findAlert();
    await settle();
    before.disabled = true;
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    await settle();
    expect(beneath).toContainElement(document.activeElement as HTMLElement);
  });

  it('after the page was left, the file is still saved and said', async () => {
    const release = heldWord(file);
    const {unmount} = await mount();
    await choose('Download Word');
    unmount();
    release();
    await waitFor(() => expect(downloads()).toHaveLength(1));
    expect(toast.success).toHaveBeenCalledWith('Word file downloaded');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('after the page was left, a failure is said in a toast', async () => {
    const release = heldWord(failing);
    const {unmount} = await mount();
    await choose('Download Word');
    unmount();
    release();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The Word file was not made'));
    expect(downloads()).toHaveLength(0);
  });

  it('gives up after 60 seconds', async () => {
    // `AbortSignal.timeout` runs on a native timer: this one is on the faked clock.
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(), ms);
      return controller.signal;
    });
    onTestFinished(() => timeout.mockRestore());
    word(() => new Promise<Response>(() => {}));
    await mount();
    vi.useFakeTimers({shouldAdvanceTime: true});
    onTestFinished(() => void vi.useRealTimers());
    await openExport();
    await userEvent.click(screen.getByRole('menuitem', {name: 'Download Word'}), {delay: null});
    await act(() => vi.advanceTimersByTimeAsync(59_000));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(await findAlert()).toHaveTextContent('The Word file was not made');
    expect(timeout).toHaveBeenCalledWith(60_000);
  });

  it('the saved protocol is empty by now: says so', async () => {
    word(() => refusal(409, 'PROTOCOL_EMPTY'));
    await mount();
    await choose('Download Word');
    const dialog = await findAlert();
    expect(dialog).toHaveTextContent('The saved protocol has no text yet.');
    expect(dialog).not.toHaveTextContent('server says boom');
  });

  it.each([
    ['the previous API', (stored: ProtocolRead) => previousRead(stored)],
    ['nothing saved yet', (stored: ProtocolRead) => ({...stored, word: false})],
  ])('%s: two items, no Word', async (_name, read) => {
    await mount({read});
    await openExport();
    expect(names()).toEqual(['Copy for PROSPERO', 'Export .md']);
  });

  it('a reader gets the same menu', async () => {
    await mount({read: (stored) => ({...stored, can_edit: false})});
    await openExport();
    expect(names()).toEqual(['Download Word', 'Copy for PROSPERO', 'Export .md']);
  });

  it('the start box has no Export', async () => {
    await mount({values: {}, read: (stored) => ({...stored, is_empty: true, word: false}), waitFor: null});
    await screen.findByRole('button', {name: 'Fill it in myself'});
    expect(slot().queryByRole('button', {name: 'Export'})).toBeNull();
  });

  it('is an icon at every width until its word fits, and is drawn at every width', async () => {
    await mount();
    expect(exportButton()).toHaveAttribute('title', 'Export');
    expect(exportButton()).toHaveAttribute('aria-label', 'Export');
    expect(exportButton()).not.toHaveClass('hidden');
  });

  it.each([
    ['while a mark can be made', '65.5rem', () => mount()],
    ['final, for who can edit', '90rem', () => mountMarked()],
    ['final, for a reader', '59.75rem', () => mountMarked({read: (stored) => ({...stored, can_edit: false})})],
    ['not final, for a reader', '59.75rem', () => mount({read: (stored) => ({...stored, can_edit: false})})],
    ['the previous API', '59.75rem', () => mount({read: (stored) => previousRead(stored)})],
  ])('gets its word from the width the bar holds it: %s', async (_name, rem, render) => {
    await render();
    wordsFrom(rem, ['Export']);
  });

  it.each([
    ['dialog of unsaved edits, by Escape', true, async () => void (await userEvent.keyboard('{Escape}'))],
    ['dialog of a failure, by Close', false, async () => void (await userEvent.click(within(alert()).getByRole('button', {name: 'Close'})))],
  ])('the focus goes back to Export when the dialog closes: %s', async (_name, unsaved, close) => {
    word(() => refusal(500, 'INTERNAL_ERROR'));
    await mount();
    if (unsaved) await type('Title', ' typed');
    await choose('Download Word');
    await findAlert();
    await close();
    await closed();
    await waitFor(() => expect(exportButton()).toHaveFocus());
  });
});

describe('More actions without Copy and Export', () => {
  const GONE = 'headerbar:hidden';
  const nothingMissing = (stored: ProtocolRead) => stored;

  it.each([
    ['something is missing', '@[37.5rem]/headerbar:hidden', {values: protocolValues(5), read: nothingMissing}],
    ['only Mark as final is left to fold', '@[30.75rem]/headerbar:hidden', {read: nothingMissing}],
    ['the previous API', '@[27.5rem]/headerbar:hidden', {read: (stored: ProtocolRead) => previousRead(stored)}],
    ['a reader', '@[27.5rem]/headerbar:hidden', {read: (stored: ProtocolRead) => ({...stored, can_edit: false})}],
  ])('goes when it would be empty: %s', async (_name, gone, options) => {
    await mount(options);
    expect(more()).toHaveClass(gone);
  });

  it('goes once the final label is drawn, when the mark cannot be withdrawn', async () => {
    await mountMarked({read: (stored) => ({...stored, marks: stored.marks && {...stored.marks, can_withdraw: false}})});
    expect(more()).toHaveClass('@[61.75rem]/headerbar:hidden');
  });

  it('stays with Withdraw', async () => {
    await mountMarked();
    expect(more().className).not.toContain(GONE);
    await userEvent.click(more());
    await screen.findByRole('menu');
    expect(names()).toEqual(['Withdraw final mark']);
  });

  it('after Withdraw the focus is on a control the bar draws', async () => {
    // The bar at a width where a More actions with nothing in it is not drawn.
    const style = document.createElement('style');
    style.textContent = `[class*="${GONE}"] { display: none; }`;
    document.head.append(style);
    onTestFinished(() => style.remove());
    await mountMarked();
    await userEvent.click(more());
    await userEvent.click(await screen.findByRole('menuitem', {name: 'Withdraw final mark'}));
    await userEvent.click(within(await findAlert()).getByRole('button', {name: 'Withdraw'}));
    await closed();
    await waitFor(() => expect(versions()).toHaveFocus());
    expect(document.body).not.toHaveFocus();
  });
});

/**
 * The bar at `width` px: jsdom has no container queries, so the classes of the bar that hold at that
 * width are written as plain rules.
 */
function barAt(width: number): () => void {
  const rules = ['.hidden { display: none; }'];
  const classes = new Set([...screen.getByTestId('slot').querySelectorAll('*')].flatMap((node) => [...node.classList]));
  const at = [...classes]
    .map((name) => ({name, match: /^@\[([\d.]+)rem\]\/headerbar:(inline-flex|inline|hidden)$/.exec(name)}))
    .filter((entry) => entry.match && width >= Number(entry.match[1]) * 16)
    .sort((one, other) => Number(one.match![1]) - Number(other.match![1]));
  for (const {name, match} of at) rules.push(`[class~="${name}"] { display: ${match![2] === 'hidden' ? 'none' : match![2]}; }`);
  const style = document.createElement('style');
  style.textContent = rules.join('\n');
  document.head.append(style);
  return () => style.remove();
}

/** A control the bar folds, by its id, and the words of its item in More actions. */
const FOLDABLE: [string, RegExp][] = [
  ['protocol-missing-total', / left$/],
  ['protocol-connect-button', /^(Connect AI agent|AI agent connected)$/],
  ['protocol-final-label', /^(Final|Amendment) /],
  ['protocol-mark-button', /^(Mark as final|Record amendment)$/],
  ['protocol-versions-button', /^Versions/],
];

describe('at every width that matters, each control is in one place and More actions is never empty', () => {
  const amendable = async () => {
    const view = await mountMarked({read: (stored) => ({...stored, marks: stored.marks && {...stored.marks, can_withdraw: false}})});
    view.fake.externalWrite({review_title: 'Changed since'});
    await view.reread();
  };
  it.each([
    ['not final, something missing', () => mount({values: protocolValues(5)})],
    ['not final, nothing missing', () => mount()],
    ['final, can be withdrawn', () => mountMarked()],
    ['final with changes, cannot be withdrawn', amendable],
    ['final, a reader', () => mountMarked({read: (stored) => ({...stored, can_edit: false})})],
    ['the previous API', () => mount({read: (stored) => previousRead(stored)})],
  ])('%s', async (_name, render) => {
    await render();
    for (const width of [320, 439, 440, 491, 492, 599, 600, 987, 988, 1600]) {
      const remove = barAt(width);
      const drawn = (id: string) => {
        const control = document.getElementById(id);
        return control !== null && isShown(control);
      };
      const trigger = screen.getByTestId('slot').querySelector<HTMLElement>('#protocol-more-button')!;
      let items: string[] = [];
      if (isShown(trigger)) {
        await userEvent.click(trigger);
        await screen.findByRole('menu');
        items = screen.queryAllByRole('menuitem').map((item) => item.textContent ?? '');
        await userEvent.keyboard('{Escape}');
        expect(items, `More actions at ${width}`).not.toHaveLength(0);
      }
      for (const [id, words] of FOLDABLE) {
        if (document.getElementById(id) === null) continue;
        const places = Number(drawn(id)) + items.filter((item) => words.test(item)).length;
        expect(places, `${id} at ${width}`).toBe(1);
      }
      expect(drawn('protocol-connect-button'), `Connect at ${width}`).toBe(
        document.getElementById('protocol-connect-button') !== null && width >= 440,
      );
      expect(drawn('protocol-versions-button'), `Versions at ${width}`).toBe(width >= 440);
      remove();
    }
  });
});

/** Every needed field written but the first `open`. */
function protocolValues(open: number) {
  const first = protocolReadWith({}).needs.slice(0, open).map((need) => need.key);
  return written((need) => first.includes(need.key));
}
