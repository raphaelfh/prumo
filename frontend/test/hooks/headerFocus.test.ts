/** Where focus goes after a dialog opened from Mark as final or Record amendment, by what the bar draws. */
import {afterEach, describe, expect, it} from 'vitest';

import {focusMarkControl, MARK_BUTTON_ID, MORE_BUTTON_ID, VERSIONS_BUTTON_ID} from '@/hooks/protocol/headerFocus';

type State = 'shown' | 'folded' | 'off' | 'foldedAndOff' | 'gone';

function bar(states: {mark: State; versions?: State}) {
  for (const [id, state] of [
    [MARK_BUTTON_ID, states.mark],
    [VERSIONS_BUTTON_ID, states.versions ?? 'shown'],
    [MORE_BUTTON_ID, 'shown'],
  ] as const) {
    if (state === 'gone') continue;
    const button = document.createElement('button');
    button.id = id;
    button.disabled = state === 'off' || state === 'foldedAndOff';
    if (state === 'folded' || state === 'foldedAndOff') button.style.display = 'none';
    document.body.append(button);
  }
}

describe('focusMarkControl', () => {
  afterEach(() => document.body.replaceChildren());

  it.each<[string, Parameters<typeof bar>[0], string]>([
    ['the button, drawn and on: itself', {mark: 'shown'}, MARK_BUTTON_ID],
    ['the button folded, its menu item on: More actions, though Versions is drawn', {mark: 'folded'}, MORE_BUTTON_ID],
    ['the button gone: Versions', {mark: 'gone'}, VERSIONS_BUTTON_ID],
    ['the button off: Versions', {mark: 'off'}, VERSIONS_BUTTON_ID],
    ['the button folded and off: Versions', {mark: 'foldedAndOff'}, VERSIONS_BUTTON_ID],
    ['the button gone and Versions folded: More actions', {mark: 'gone', versions: 'folded'}, MORE_BUTTON_ID],
  ])('%s', (_when, states, expected) => {
    bar(states);
    focusMarkControl();
    expect(document.activeElement?.id).toBe(expected);
  });
});
