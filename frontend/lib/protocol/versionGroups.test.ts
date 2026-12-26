import {describe, expect, it} from 'vitest';

import type {ProtocolVersionRead} from '@/lib/protocol/fields';
import {versionEntries} from '@/lib/protocol/versionGroups';

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const at = (minutes: number): string => new Date(T0 + minutes * 60_000).toISOString();

function version(number: number, minutes: number, over: Partial<ProtocolVersionRead> = {}): ProtocolVersionRead {
  return {
    number,
    origin: 'agent',
    author_id: 'u1',
    author_name: 'Ana',
    author_is_member: true,
    agent_connection_id: 'c1',
    agent_name: 'Claude',
    note: null,
    restored_from: null,
    protocol_revision: 1,
    changed_fields: [],
    created_at: at(minutes),
    ...over,
  };
}

const numbers = (entries: ReturnType<typeof versionEntries>): string[] =>
  entries.map((entry) => {
    if (entry.kind === 'version') return `v${entry.version.number}`;
    if (entry.kind === 'agent-group') return `g${entry.versions.map((item) => item.number).join('+')}`;
    return 'screening';
  });

describe('versionEntries', () => {
  it('never folds a marked version into a group', () => {
    const items = [version(4, 3), version(3, 2), version(2, 1), version(1, 0)];
    expect(numbers(versionEntries(items, null, true, [2]))).toEqual(['g4+3', 'v2', 'v1']);
    expect(numbers(versionEntries(items, null, true, [3]))).toEqual(['v4', 'v3', 'g2+1']);
  });

  it('groups writes of one connection at most ten minutes apart', () => {
    // newest first: 13, 4 and 0 minutes after the first write
    const items = [version(3, 13), version(2, 4), version(1, 0)];
    expect(numbers(versionEntries(items, null, true))).toEqual(['g3+2+1']);
    // 0 and 11 minutes apart: two entries
    expect(numbers(versionEntries([version(2, 11), version(1, 0)], null, true))).toEqual(['v2', 'v1']);
    // exactly ten minutes is still one group
    expect(numbers(versionEntries([version(2, 10), version(1, 0)], null, true))).toEqual(['g2+1']);
  });

  it('does not group another connection, a person, or a write that is not directly after', () => {
    const other = version(3, 5, {agent_connection_id: 'c2'});
    expect(numbers(versionEntries([other, version(2, 4), version(1, 0)], null, true))).toEqual(['v3', 'g2+1']);
    const person = version(2, 3, {origin: 'edit', agent_connection_id: null});
    expect(numbers(versionEntries([version(3, 5), person, version(1, 0)], null, true))).toEqual(['v3', 'v2', 'v1']);
    // a connection that is not known is never "the same"
    const unknown = [version(2, 1, {agent_connection_id: null}), version(1, 0, {agent_connection_id: null})];
    expect(numbers(versionEntries(unknown, null, true))).toEqual(['v2', 'v1']);
    // a hole in the numbers: the version between was not loaded or is not an agent write
    expect(numbers(versionEntries([version(5, 2), version(3, 1)], null, true))).toEqual(['v5', 'v3']);
  });

  it('gives the same groups whatever page they arrived in', () => {
    const all = [version(6, 40), version(5, 22), version(4, 20), version(3, 8), version(2, 7), version(1, -10)];
    const whole = numbers(versionEntries(all, null, true));
    expect(whole).toEqual(['v6', 'g5+4', 'g3+2', 'v1']);
    // pages of two: the group that crosses a boundary is whole once both pages are in
    for (const size of [1, 2, 3, 4, 5, 6]) {
      const loaded: ProtocolVersionRead[] = [];
      for (let from = 0; from < all.length; from += size) loaded.push(...all.slice(from, from + size));
      expect(numbers(versionEntries(loaded, null, true))).toEqual(whole);
    }
    // while only the first page is in, a group is the part that is in
    expect(numbers(versionEntries(all.slice(0, 3), null, false))).toEqual(['v6', 'g5+4']);
    expect(numbers(versionEntries(all.slice(0, 4), null, false))).toEqual(['v6', 'g5+4', 'v3']);
  });

  it('puts the start of screening between the versions around it and splits a group there', () => {
    const items = [version(4, 12), version(3, 8), version(2, 4), version(1, 0)];
    expect(numbers(versionEntries(items, at(6), true))).toEqual(['g4+3', 'screening', 'g2+1']);
    // a version made at the very moment was made after screening began
    expect(numbers(versionEntries(items, at(8), true))).toEqual(['g4+3', 'screening', 'g2+1']);
    // the divider carries its own date
    expect(versionEntries(items, at(6), true)).toContainEqual({kind: 'screening-began', at: at(6)});
    // after every loaded version: first
    expect(numbers(versionEntries(items, at(30), false))[0]).toBe('screening');
  });

  it('puts it last only when the whole history is loaded', () => {
    const items = [version(2, 4, {origin: 'edit', agent_connection_id: null}), version(1, 0, {origin: 'baseline', agent_connection_id: null})];
    // screening began before the oldest version in hand: an older page may hold more
    expect(numbers(versionEntries(items, at(-60), false))).toEqual(['v2', 'v1']);
    expect(numbers(versionEntries(items, at(-60), true))).toEqual(['v2', 'v1', 'screening']);
    // never began: no divider at all
    expect(numbers(versionEntries(items, null, true))).toEqual(['v2', 'v1']);
  });

  it('is empty for no versions, and shows only the divider when screening began on an empty history', () => {
    expect(versionEntries([], null, true)).toEqual([]);
    expect(numbers(versionEntries([], at(0), true))).toEqual(['screening']);
    expect(versionEntries([], at(0), false)).toEqual([]);
  });
});
