import {act, renderHook} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {useReviewNavigation, type ReviewQuestion} from '@/hooks/extraction/useReviewNavigation';

const rows: ReviewQuestion[] = [
  {instanceId: 'i', fieldId: 'a', sectionId: 's', label: 'A', place: 'S', pending: true, shown: true, needsLook: false},
  {instanceId: 'i', fieldId: 'b', sectionId: 's', label: 'B', place: 'S', pending: false, shown: true, needsLook: false},
  {instanceId: 'j', fieldId: 'c', sectionId: 't', label: 'C', place: 'T', pending: true, shown: true, needsLook: false},
];
// Two entries of one group; the second is under another tab.
const entries: ReviewQuestion[] = [
  {instanceId: 'm1', fieldId: 'a', sectionId: 's', label: 'A', place: 'Model 1', pending: false, shown: true, needsLook: false},
  {instanceId: 'm2', fieldId: 'a', sectionId: 's', label: 'A', place: 'Model 2', pending: true, shown: false, needsLook: false},
];
describe('useReviewNavigation', () => {
  it('goes to the next empty question, round to the start, and keeps one disclosure', () => {
    const {result} = renderHook(() => useReviewNavigation({rows, scope: 'run'}));
    expect(result.current.current?.fieldId).toBe('a');
    act(() => result.current.next());
    expect(result.current.current?.fieldId).toBe('a');
    act(() => result.current.next());
    expect(result.current.current?.fieldId).toBe('c');
    act(() => result.current.next());
    expect(result.current.current?.fieldId).toBe('a');
    act(() => result.current.next());
    act(() => result.current.previous());
    expect(result.current.current?.fieldId).toBe('b');
    act(() => result.current.toggleDisclosure(rows[0]));
    act(() => result.current.toggleDisclosure(rows[2]));
    expect(result.current.open?.fieldId).toBe('c');
    expect(result.current.current?.fieldId).toBe('b');
  });
  it('reaches a question of an entry that is not on screen', () => {
    const onNavigate = vi.fn();
    const {result} = renderHook(() => useReviewNavigation({rows: entries, scope: 'run', onNavigate}));
    expect(result.current.canNext).toBe(true);
    act(() => result.current.next());
    expect(onNavigate).toHaveBeenCalledWith(entries[1]);
  });
  it('stays on the same question when another entry is opened', () => {
    const two = (shown: 'm1' | 'm2') => ['m1', 'm2'].flatMap(id => ['a', 'b'].map(fieldId =>
      ({instanceId: id, fieldId, sectionId: 's', label: fieldId, place: id, pending: false, shown: id === shown, needsLook: false})));
    const {result, rerender} = renderHook(({items}) => useReviewNavigation({rows: items, scope: 'run'}), {initialProps: {items: two('m1')}});
    act(() => result.current.activate({instanceId: 'm1', fieldId: 'b'}));
    rerender({items: two('m2')});
    expect(result.current.current).toMatchObject({instanceId: 'm2', fieldId: 'b'});
  });
  it('goes to what the caller looks for instead of the empty ones', () => {
    const {result} = renderHook(() => useReviewNavigation({rows, scope: 'run'}));
    act(() => result.current.next(row => row.fieldId === 'b'));
    expect(result.current.current?.fieldId).toBe('b');
  });
  it('clears invalid coordinates and focus on article or entry changes', () => {
    const {result, rerender} = renderHook(({scope, items}) => useReviewNavigation({rows: items, scope}), {initialProps: {scope: 'a', items: rows}});
    act(() => {result.current.activate(rows[2]); result.current.toggleFocus();});
    rerender({scope: 'b', items: rows.slice(0, 1)});
    expect(result.current.current?.fieldId).toBe('a');
    expect(result.current.focused).toBe(false);
    expect(result.current.open).toBeNull();
  });
  it('focuses only explicit navigation destinations', () => {
    const onNavigate = vi.fn();
    const {result} = renderHook(() => useReviewNavigation({rows, scope: 'run', onNavigate}));
    act(() => result.current.toggleDisclosure(rows[0]));
    expect(onNavigate).not.toHaveBeenCalled();
    act(() => result.current.next());
    expect(onNavigate).toHaveBeenCalledWith(rows[0]);
  });
});

import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';

describe('review shortcut guards', () => {
  it.each(['select', 'editable child', 'shadow editable child', 'menu', 'dialog'])('does not accept inside %s', kind => {
    const handler = vi.fn();
    renderHook(() => useKeyboardShortcuts({enabled: true, bindings: [{type: 'chord', key: 'a', handler}]}));
    const host = document.createElement(kind === 'select' ? 'select' : 'div');
    document.body.appendChild(host);
    let target: HTMLElement = host;
    if (kind.includes('editable')) {
      const parent = document.createElement('div');
      parent.setAttribute('contenteditable', 'true');
      target = document.createElement('span');
      parent.appendChild(target);
      if (kind.startsWith('shadow')) host.attachShadow({mode: 'open'}).appendChild(parent);
      else host.appendChild(parent);
    }
    if (kind === 'menu' || kind === 'dialog') {host.setAttribute('role', kind); host.setAttribute('data-state', 'open'); target = document.body;}
    target.dispatchEvent(new KeyboardEvent('keydown', {key: 'a', bubbles: true, composed: true}));
    expect(handler).not.toHaveBeenCalled();
    host.remove();
  });
});
