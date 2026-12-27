import {describe, expect, it} from 'vitest';

import {leaveDecision, type Unsaved} from './leaveDecision';

const NOTHING: Unsaved = {protocol: false, strategy: false, strategySentOnLeave: false, halfTyped: false};
const WAITING = {strategy: true, strategySentOnLeave: true};
const FAILED = {strategy: true, strategySentOnLeave: false};
const EXITS = ['inside', 'elsewhere', 'out'] as const;

describe('leaveDecision', () => {
  it.each([
    ['nothing', {}, 'elsewhere', false, false],
    ['protocol edits and a waiting strategy', {protocol: true, ...WAITING}, 'elsewhere', true, false],
    ['protocol edits and a failed strategy', {protocol: true, ...FAILED}, 'elsewhere', true, true],
    ['a waiting strategy alone', WAITING, 'elsewhere', false, false],
    ['a waiting strategy alone', WAITING, 'out', true, false],
    ['a half-typed box and a waiting strategy', {halfTyped: true, ...WAITING}, 'elsewhere', true, false],
    ['everything', {protocol: true, halfTyped: true, ...FAILED}, 'inside', false, false],
  ] as const)('%s: %o, going %s', (_, unsaved, to, asks, dropsStrategy) => {
    expect(leaveDecision({...NOTHING, ...unsaved}, to)).toEqual({asks, dropsStrategy});
  });

  const flag = [false, true];
  const states = flag.flatMap((protocol) =>
    flag.flatMap((strategy) =>
      flag.flatMap((strategySentOnLeave) => flag.map((halfTyped) => ({protocol, strategy, strategySentOnLeave, halfTyped}))),
    ),
  );
  const all = states.flatMap((unsaved) => EXITS.map((to) => ({to, ...unsaved})));

  it.each(all)(
    '$to: protocol $protocol, strategy $strategy (sent on leave $strategySentOnLeave), half typed $halfTyped',
    ({to, ...unsaved}) => {
      const {asks, dropsStrategy} = leaveDecision(unsaved, to);
      // Only a strategy that leaving does not send is lost with it, and it is dropped by an answer alone.
      const lost = unsaved.strategy && !unsaved.strategySentOnLeave;
      expect(dropsStrategy).toBe(to !== 'inside' && lost);
      if (to === 'inside') expect(asks).toBe(false);
      if (to === 'elsewhere') expect(asks).toBe([unsaved.protocol, unsaved.halfTyped, lost].includes(true));
      // Out of the app nothing is sent any more: any unsaved work asks.
      if (to === 'out') expect(asks).toBe([unsaved.protocol, unsaved.halfTyped, unsaved.strategy].includes(true));
      if (dropsStrategy) expect(asks).toBe(true);
    },
  );
});
