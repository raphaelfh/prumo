import {act, renderHook} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const auth = vi.hoisted(() => ({userId: 'u1'}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: auth.userId}, loading: false})}));

import {fitSidePanel, useSidePanel} from './useSidePanel';

describe('fitSidePanel', () => {
  it('allows half the room beside the sidebar, up to 640', () => {
    expect(fitSidePanel(1440, 280)).toEqual({aside: false, max: 580});
    expect(fitSidePanel(1800, 280)).toEqual({aside: false, max: 640});
  });

  it('leaves the content 480', () => {
    expect(fitSidePanel(1150, 280)).toEqual({aside: false, max: 390});
  });

  it('steps the sidebar aside only when the narrowest panel would not leave 480', () => {
    expect(fitSidePanel(1080, 280)).toEqual({aside: false, max: 320});
    expect(fitSidePanel(1079, 280)).toEqual({aside: true, max: 539});
    expect(fitSidePanel(900, 0)).toEqual({aside: false, max: 420});
  });

  it('puts no limit on an unmeasured frame', () => {
    expect(fitSidePanel(0, 280)).toEqual({aside: false, max: 640});
  });
});

describe('useSidePanel', () => {
  beforeEach(() => {
    localStorage.clear();
    auth.userId = 'u1';
  });

  it('starts closed with nothing chosen', () => {
    const {result} = renderHook(() => useSidePanel('duplicates'));
    expect(result.current).toMatchObject({open: false, view: null});
  });

  it('remembers open state and view per person and page type', () => {
    const first = renderHook(() => useSidePanel('duplicates'));
    act(() => first.result.current.show('keys'));
    first.unmount();

    expect(renderHook(() => useSidePanel('duplicates')).result.current).toMatchObject({open: true, view: 'keys'});
    expect(renderHook(() => useSidePanel('records')).result.current).toMatchObject({open: false, view: null});
    auth.userId = 'u2';
    const other = renderHook(() => useSidePanel('duplicates'));
    expect(other.result.current).toMatchObject({open: false, view: null});
    expect(other.result.current.id).toContain('u2');
  });

  it('keeps the view through close and toggle', () => {
    const {result} = renderHook(() => useSidePanel('duplicates'));
    act(() => result.current.show('keys'));
    act(() => result.current.close());
    expect(result.current).toMatchObject({open: false, view: 'keys'});
    act(() => result.current.toggle());
    expect(result.current).toMatchObject({open: true, view: 'keys'});
  });

  it('survives an unreadable stored value', () => {
    localStorage.setItem('prumo:side-panel:u1:duplicates', 'garbage');
    expect(renderHook(() => useSidePanel('duplicates')).result.current.open).toBe(false);
  });
});
