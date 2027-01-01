/**
 * useTemplateFocus: the render-phase sequence comparison behind the config
 * bar's ✨ trigger. The guard is the sequence, not the callback — a fresh
 * callback identity on every render must not re-fire it.
 */
import {renderHook} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {NO_FOCUS_REQUEST, useTemplateFocus, type TemplateFocusRequest} from './useTemplateFocus';

const asked = (seq: number): TemplateFocusRequest => ({seq, target: {kind: 'template'}});

describe('useTemplateFocus', () => {
  it('does nothing while nothing was asked', () => {
    const onFocus = vi.fn();
    renderHook(() => useTemplateFocus(NO_FOCUS_REQUEST, onFocus));
    expect(onFocus).not.toHaveBeenCalled();
  });

  it('answers a request that waits at mount, with its target', () => {
    const onFocus = vi.fn();
    renderHook(() => useTemplateFocus({seq: 1, target: {kind: 'numbers'}}, onFocus));
    expect(onFocus).toHaveBeenCalledExactlyOnceWith({kind: 'numbers'});
  });

  it('fires once per new sequence value and not on a same-value rerender', () => {
    const onFocus = vi.fn();
    const {rerender} = renderHook(
      ({seq}) => useTemplateFocus(asked(seq), () => onFocus(seq)),
      {initialProps: {seq: 0}},
    );

    rerender({seq: 1});
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(onFocus).toHaveBeenLastCalledWith(1);

    rerender({seq: 1});
    rerender({seq: 1});
    expect(onFocus).toHaveBeenCalledTimes(1);

    rerender({seq: 2});
    expect(onFocus).toHaveBeenCalledTimes(2);
    expect(onFocus).toHaveBeenLastCalledWith(2);
  });
});
