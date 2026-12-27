import {renderHook} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {screeningKeyAction} from '@/lib/screening/keymap';
import {setSingleKeys} from '@/lib/singleKeys';

function key(k: string, overrides: Partial<Parameters<typeof screeningKeyAction>[0]> = {}) {
  return {key: k, metaKey: false, ctrlKey: false, altKey: false, target: document.body, ...overrides};
}

describe('screeningKeyAction', () => {
  it('includes on 1', () => {
    expect(screeningKeyAction(key('1'), false)).toEqual({kind: 'decide', decision: 'include'});
  });

  it.each(['2', 'e', 'E'])('opens the reasons on %s', (k) => {
    expect(screeningKeyAction(key(k), false)).toEqual({kind: 'open_reasons'});
  });

  it('picks reason n-1 while reasons are open', () => {
    expect(screeningKeyAction(key('2'), true)).toEqual({kind: 'reason', index: 1});
    expect(screeningKeyAction(key('9'), true)).toEqual({kind: 'reason', index: 8});
    // While reasons are open, digits pick reasons and `e` does nothing.
    expect(screeningKeyAction(key('e'), true)).toBeNull();
    expect(screeningKeyAction(key('0'), true)).toBeNull();
  });

  it('ignores keys with modifiers', () => {
    expect(screeningKeyAction(key('1', {ctrlKey: true}), false)).toBeNull();
    expect(screeningKeyAction(key('1', {metaKey: true}), false)).toBeNull();
    expect(screeningKeyAction(key('1', {altKey: true}), false)).toBeNull();
  });

  it('ignores keys typed into a text field', () => {
    for (const tag of ['textarea', 'input', 'select']) {
      expect(screeningKeyAction(key('1', {target: document.createElement(tag)}), false)).toBeNull();
    }
    const editable = document.createElement('div');
    // jsdom implements neither `isContentEditable` nor the property's reflection.
    editable.setAttribute('contenteditable', 'true');
    expect(screeningKeyAction(key('1', {target: editable}), false)).toBeNull();
  });

  it('ignores unknown keys', () => {
    expect(screeningKeyAction(key('x'), false)).toBeNull();
    expect(screeningKeyAction(key('3'), false)).toBeNull();
    expect(screeningKeyAction(key('4'), false)).toBeNull();
    expect(screeningKeyAction(key('Escape'), true)).toBeNull();
  });

  it('does nothing while single keys are off, and works again at once', () => {
    setSingleKeys(false);
    expect(screeningKeyAction(key('1'), false)).toBeNull();
    expect(screeningKeyAction(key('e'), false)).toBeNull();
    expect(screeningKeyAction(key('2'), true)).toBeNull();
    setSingleKeys(true);
    expect(screeningKeyAction(key('1'), false)).toEqual({kind: 'decide', decision: 'include'});
  });

  it.each(['e', '1'])('leaves %s after G alone, also when it hears it before the shell', (letter) => {
    renderHook(() =>
      useKeyboardShortcuts({
        enabled: true,
        bindings: [{type: 'sequence', prefix: 'g', key: 'a', handler: vi.fn()}],
      }),
    );
    document.body.dispatchEvent(new KeyboardEvent('keydown', {key: 'g', bubbles: true}));
    expect(screeningKeyAction(key(letter), false)).toBeNull();
    expect(screeningKeyAction(key(letter), false)).not.toBeNull();
  });
});
