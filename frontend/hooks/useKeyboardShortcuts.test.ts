import {describe, it, expect, vi, beforeEach, afterEach} from 'vitest';
import {render, renderHook} from '@testing-library/react';
import {createElement} from 'react';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {setSingleKeys} from '@/lib/singleKeys';
import {useKeyboardShortcuts, type Binding} from './useKeyboardShortcuts';

function fireKeydown(
  key: string,
  opts: {meta?: boolean; ctrl?: boolean; alt?: boolean; shift?: boolean; repeat?: boolean; target?: HTMLElement} = {},
) {
  const target = opts.target ?? document.body;
  const event = new KeyboardEvent('keydown', {
    key,
    metaKey: opts.meta ?? false,
    ctrlKey: opts.ctrl ?? false,
    altKey: opts.alt ?? false,
    shiftKey: opts.shift ?? false,
    repeat: opts.repeat ?? false,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

function focusedInput(): HTMLInputElement {
  const input = document.createElement('input');
  document.body.appendChild(input);
  input.focus();
  return input;
}

function openDialog(): HTMLElement {
  const dialog = document.createElement('div');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('data-state', 'open');
  document.body.appendChild(dialog);
  return dialog;
}

describe('useKeyboardShortcuts', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', {userAgent: 'Mozilla/5.0 (Macintosh)'});
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  describe('a field that leaves the page while somebody types in it', () => {
    const typing = (last = 'a') => {
      const handler = vi.fn();
      renderHook(() => useKeyboardShortcuts({bindings: [{type: 'chord', key: 'f', handler}, {type: 'sequence', prefix: 'g', key: 'o', handler}], enabled: true}));
      const input = focusedInput();
      fireKeydown(last, {target: input});
      input.remove();
      return handler;
    };

    it('the keys that still come are text, until the focus or the pointer goes elsewhere', () => {
      const handler = typing();
      for (const key of ['f', 'g', 'o', 'f']) fireKeydown(key);
      expect(handler).not.toHaveBeenCalled();
      document.body.dispatchEvent(new Event('pointerdown', {bubbles: true}));
      fireKeydown('f');
      expect(handler).toHaveBeenCalledOnce();
    });

    it('a field that closed on Enter was finished: the next key is a shortcut', () => {
      const handler = typing('Enter');
      fireKeydown('f');
      expect(handler).toHaveBeenCalledOnce();
    });
  });

  it('triggers chord handler with mod key', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'b', mod: true, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    fireKeydown('b', {meta: true});
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['role="combobox"', 'role', 'combobox'],
    ['aria-haspopup="listbox"', 'aria-haspopup', 'listbox'],
  ])('leaves a bare key to a focused %s trigger (its typeahead) but keeps mod chords and other targets', (_label, name, value) => {
    const bare = vi.fn();
    const mod = vi.fn();
    const bindings: Binding[] = [
      {type: 'chord', key: 'a', handler: bare},
      {type: 'chord', key: 'b', mod: true, handler: mod},
    ];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));
    const trigger = document.createElement('button');
    trigger.setAttribute(name, value);
    document.body.appendChild(trigger);
    trigger.focus();

    expect(fireKeydown('a', {target: trigger}).defaultPrevented).toBe(false);
    expect(bare).not.toHaveBeenCalled();
    fireKeydown('b', {meta: true, target: trigger});
    expect(mod).toHaveBeenCalledTimes(1);

    const plain = document.createElement('button');
    document.body.appendChild(plain);
    plain.focus();
    fireKeydown('a', {target: plain});
    expect(bare).toHaveBeenCalledTimes(1);
  });

  it('does not trigger when disabled', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'b', mod: true, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: false}));

    fireKeydown('b', {meta: true});
    expect(handler).not.toHaveBeenCalled();
  });

  it('triggers sequence after prefix within timeout', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'sequence', prefix: 'g', key: 'a', handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    fireKeydown('g');
    fireKeydown('a');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('cancels sequence after timeout', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'sequence', prefix: 'g', key: 'a', handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    fireKeydown('g');
    vi.advanceTimersByTime(1600);
    fireKeydown('a');
    expect(handler).not.toHaveBeenCalled();
  });

  it('ignores keydown when target is an input', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'sequence', prefix: 'g', key: 'a', handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    const input = focusedInput();
    fireKeydown('g', {target: input});
    fireKeydown('a', {target: input});
    expect(handler).not.toHaveBeenCalled();
  });

  it('still triggers chord with mod even inside input', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'b', mod: true, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    fireKeydown('b', {meta: true, target: focusedInput()});
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('matches a chord by code when the binding names one', () => {
    // Shift+\ reports key '|' on real keyboards; the physical code is stable.
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: '\\', code: 'Backslash', mod: true, shift: true, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));
    const press = (key: string, code: string) =>
      window.dispatchEvent(new KeyboardEvent('keydown', {
        key, code, ctrlKey: true, metaKey: true, shiftKey: true, bubbles: true, cancelable: true,
      }));

    press('|', 'Backslash');
    expect(handler).toHaveBeenCalledTimes(1);
    press('\\', 'IntlBackslash');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('claims a mod chord before the focused element handles the key', () => {
    // Radix skips a defaultPrevented key: a focused Select trigger opens on ⌘↵ otherwise.
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'Enter', mod: true, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));
    const trigger = document.createElement('button');
    document.body.appendChild(trigger);
    let claimedBeforeTrigger: boolean | undefined;
    trigger.addEventListener('keydown', (e) => (claimedBeforeTrigger = e.defaultPrevented));

    fireKeydown('Enter', {meta: true, target: trigger});
    expect(handler).toHaveBeenCalledTimes(1);
    expect(claimedBeforeTrigger).toBe(true);
  });

  it('lets the focused element handle a bare key before a binding claims it', () => {
    // Escape closes the innermost Radix layer only while it is not defaultPrevented.
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'Escape', allowInDialogs: true, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));
    const option = document.createElement('div');
    document.body.appendChild(option);
    let claimedBeforeOption: boolean | undefined;
    option.addEventListener('keydown', (e) => (claimedBeforeOption = e.defaultPrevented));

    const event = fireKeydown('Escape', {target: option});
    expect(event.defaultPrevented).toBe(true);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(claimedBeforeOption).toBe(false);
  });

  it('keeps a bare chord out of inputs', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'j', handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    fireKeydown('j', {target: focusedInput()});
    expect(handler).not.toHaveBeenCalled();
  });

  it('keeps a mod chord out of inputs when allowInInputs is false', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'k', mod: true, allowInInputs: false, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    fireKeydown('k', {meta: true, target: focusedInput()});
    expect(handler).not.toHaveBeenCalled();
    fireKeydown('k', {meta: true});
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('fires a bare chord only while no modifier is held', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'j', handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    fireKeydown('j', {alt: true});
    fireKeydown('j', {ctrl: true});
    fireKeydown('j', {meta: true});
    expect(handler).not.toHaveBeenCalled();
    fireKeydown('j');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('ignores when an open dialog is present', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'sequence', prefix: 'g', key: 'a', handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    openDialog();
    fireKeydown('g');
    fireKeydown('a');
    expect(handler).not.toHaveBeenCalled();
  });

  it('swallows a chord while a dialog is open', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'b', mod: true, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    openDialog();
    fireKeydown('b', {meta: true});
    expect(handler).not.toHaveBeenCalled();
  });

  it('swallows a chord while a Radix AlertDialog is open', () => {
    // A confirm renders role="alertdialog", not "dialog": a chord that fires
    // under it silently changes what the confirm's buttons do.
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'q', mod: true, shift: true, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));
    const {unmount} = render(
      createElement(
        AlertDialog,
        {open: true},
        createElement(
          AlertDialogContent,
          null,
          createElement(AlertDialogTitle, null, 'Discard changes?'),
          createElement(AlertDialogDescription, null, 'Unsaved edits are lost.'),
        ),
      ),
    );

    // Precondition: the open confirm is in the document under its real role.
    expect(document.querySelector('[role="alertdialog"][data-state="open"]')).not.toBeNull();
    fireKeydown('q', {meta: true, shift: true});
    expect(handler).not.toHaveBeenCalled();
    // Unmount before afterEach clears the body out from under the portal.
    unmount();
  });

  it('fires an allowInDialogs chord while a dialog is open', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'k', mod: true, allowInDialogs: true, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    openDialog();
    fireKeydown('k', {meta: true});
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('does not arm a sequence prefix pressed while a dialog is open', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'sequence', prefix: 'g', key: 'a', handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    const dialog = openDialog();
    fireKeydown('g');
    dialog.remove();
    fireKeydown('a');
    expect(handler).not.toHaveBeenCalled();
  });

  it('does not complete a sequence once a dialog has opened', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'sequence', prefix: 'g', key: 'a', handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    fireKeydown('g');
    openDialog();
    fireKeydown('a');
    expect(handler).not.toHaveBeenCalled();
  });

  it('queries the document for an open dialog only once a binding matches', () => {
    const bindings: Binding[] = [
      {type: 'chord', key: 'b', mod: true, handler: vi.fn()},
      {type: 'chord', key: 'j', handler: vi.fn()},
      {type: 'sequence', prefix: 'g', key: 'a', handler: vi.fn()},
    ];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));
    const input = focusedInput();
    const query = vi.spyOn(document, 'querySelector');

    // Typing in a field, even a bound letter, and a key nothing binds.
    for (const key of ['x', 'j', 'g', 'a']) fireKeydown(key, {target: input});
    fireKeydown('x');
    expect(query).not.toHaveBeenCalled();

    // Precondition: a matching chord does query, so the spy sees the guard.
    fireKeydown('b', {meta: true});
    expect(query).toHaveBeenCalled();
  });

  it('is case-insensitive on letter keys', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'sequence', prefix: 'g', key: 'a', handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    fireKeydown('G');
    fireKeydown('A');
    expect(handler).toHaveBeenCalledTimes(1);
  });
  it('yields a bare key to a focused button or link when the binding asks', () => {
    const handler = vi.fn();
    const bindings: Binding[] = [{type: 'chord', key: 'Enter', yieldToControls: true, handler}];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    for (const tag of ['button', 'a'] as const) {
      const control = document.createElement(tag);
      if (tag === 'a') control.setAttribute('href', '#x');
      document.body.appendChild(control);
      control.focus();
      const event = fireKeydown('Enter', {target: control});
      // The control's own Enter (its click) is left alone.
      expect(event.defaultPrevented).toBe(false);
    }
    expect(handler).not.toHaveBeenCalled();

    // Precondition: the same key with nothing focused does fire.
    fireKeydown('Enter');
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('fires once for a held key whose binding ignores repeats', () => {
    const once = vi.fn();
    const every = vi.fn();
    const bindings: Binding[] = [
      {type: 'chord', key: 's', ignoreRepeat: true, handler: once},
      {type: 'chord', key: 'j', handler: every},
    ];
    renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));

    fireKeydown('s');
    // The held key is still claimed, so the browser does nothing with it either.
    expect(fireKeydown('s', {repeat: true}).defaultPrevented).toBe(true);
    fireKeydown('s', {repeat: true});
    expect(once).toHaveBeenCalledTimes(1);

    // A binding that does not ask still follows a held key.
    fireKeydown('j');
    fireKeydown('j', {repeat: true});
    expect(every).toHaveBeenCalledTimes(2);
  });

  describe('one memory of G for the window', () => {
    /** The shell's `G A` and a page's own `e`, `a` and arrow, as two hooks. */
    function setup(first: 'shell' | 'page') {
      const go = vi.fn();
      const page = {e: vi.fn(), a: vi.fn(), down: vi.fn()};
      const shellBindings: Binding[] = [{type: 'sequence', prefix: 'g', key: 'a', handler: go}];
      const pageBindings: Binding[] = [
        {type: 'chord', key: 'e', handler: page.e},
        {type: 'chord', key: 'a', handler: page.a},
        {type: 'chord', key: 'ArrowDown', handler: page.down},
      ];
      const order = first === 'shell' ? [shellBindings, pageBindings] : [pageBindings, shellBindings];
      for (const bindings of order) renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));
      return {go, page};
    }

    it.each(['shell', 'page'] as const)(
      'a letter after G runs no page key, whichever hook hears it first (%s)',
      (first) => {
        const {go, page} = setup(first);
        // Bound by the sequence: it runs that, and only that.
        fireKeydown('g');
        fireKeydown('a');
        expect(go).toHaveBeenCalledTimes(1);
        expect(page.a).not.toHaveBeenCalled();
        // Bound by the page alone: nothing runs.
        fireKeydown('g');
        fireKeydown('e');
        expect(page.e).not.toHaveBeenCalled();
        // The memory lasts one key.
        fireKeydown('e');
        expect(page.e).toHaveBeenCalledTimes(1);
      },
    );

    it.each(['shell', 'page'] as const)('the letter works again after the time is over (%s first)', (first) => {
      const {page} = setup(first);
      fireKeydown('g');
      vi.advanceTimersByTime(1499);
      fireKeydown('e');
      expect(page.e).not.toHaveBeenCalled();
      fireKeydown('g');
      vi.advanceTimersByTime(1501);
      fireKeydown('e');
      expect(page.e).toHaveBeenCalledTimes(1);
    });

    it.each(['shell', 'page'] as const)('a G that is held or pressed twice still waits for its letter (%s first)', (first) => {
      const {go, page} = setup(first);
      fireKeydown('g');
      fireKeydown('g', {repeat: true});
      fireKeydown('e');
      expect(page.e).not.toHaveBeenCalled();
      fireKeydown('g');
      fireKeydown('g');
      fireKeydown('a');
      expect(go).toHaveBeenCalledTimes(1);
    });

    it('an arrow after G still works, and ends the wait', () => {
      const {page} = setup('page');
      fireKeydown('g');
      fireKeydown('ArrowDown');
      expect(page.down).toHaveBeenCalledTimes(1);
      fireKeydown('e');
      expect(page.e).toHaveBeenCalledTimes(1);
    });

    it('keeps the memory when another hook goes off between the two keys', () => {
      const {page} = setup('shell');
      const other = renderHook(() => useKeyboardShortcuts({bindings: [], enabled: true}));
      fireKeydown('g');
      other.unmount();
      fireKeydown('e');
      expect(page.e).not.toHaveBeenCalled();
    });

    it('forgets G when the last hook goes', () => {
      const bindings: Binding[] = [{type: 'sequence', prefix: 'g', key: 'a', handler: vi.fn()}];
      const last = renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));
      fireKeydown('g');
      last.unmount();
      const {page} = setup('page');
      fireKeydown('e');
      expect(page.e).toHaveBeenCalledTimes(1);
    });
  });

  describe('single keys off', () => {
    const NAMED = ['Enter', 'Escape', 'ArrowDown', 'ArrowUp'];

    function setup() {
      const ran = vi.fn();
      const bindings: Binding[] = [
        ...['e', '1', ...NAMED].map((key): Binding => ({type: 'chord', key, handler: () => ran(key)})),
        {type: 'chord', key: '?', shift: true, handler: () => ran('?')},
        {type: 'chord', key: 'b', mod: true, handler: () => ran('mod+b')},
        {type: 'sequence', prefix: 'g', key: 'a', handler: () => ran('g a')},
      ];
      renderHook(() => useKeyboardShortcuts({bindings, enabled: true}));
      return ran;
    }
    const pressSingle = () => {
      const events = [fireKeydown('e'), fireKeydown('1'), fireKeydown('?', {shift: true}), fireKeydown('g'), fireKeydown('a')];
      return events.some((event) => event.defaultPrevented);
    };

    it('letters, digits, ? and G do nothing; Enter, Esc, arrows and mod keys work', () => {
      const ran = setup();
      setSingleKeys(false);
      // Left to the browser and to speech tools too.
      expect(pressSingle()).toBe(false);
      expect(ran).not.toHaveBeenCalled();

      for (const key of NAMED) fireKeydown(key);
      fireKeydown('b', {meta: true});
      expect(ran.mock.calls.flat()).toEqual([...NAMED, 'mod+b']);
    });

    it('switching it on works at once, without a reload', () => {
      const ran = setup();
      setSingleKeys(false);
      pressSingle();
      setSingleKeys(true);
      pressSingle();
      expect(ran.mock.calls.flat()).toEqual(['e', '1', '?', 'g a']);
    });
  });
});
