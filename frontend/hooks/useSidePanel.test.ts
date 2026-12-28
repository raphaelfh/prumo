import {act, renderHook} from '@testing-library/react';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const auth = vi.hoisted(() => ({userId: 'u1'}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: auth.userId}, loading: false})}));
const screenIs = vi.hoisted(() => ({cover: false}));
vi.mock('@/hooks/use-mobile', () => ({useIsPanelCover: () => screenIs.cover}));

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
    screenIs.cover = false;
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

  describe('the page needs its main view', () => {
    const open = (needsStart: boolean) =>
      renderHook(({needs}) => useSidePanel('records', {start: 'main', needsStart: needs}), {initialProps: {needs: needsStart}});
    const stored = () => localStorage.getItem('prumo:side-panel:u1:records');

    it('it is open there, and nothing is remembered', () => {
      const {result, rerender} = open(false);
      expect(result.current.open).toBe(false);
      rerender({needs: true});
      expect(result.current).toMatchObject({open: true, view: 'main'});
      expect(stored()).toBeNull();
      rerender({needs: false});
      expect(result.current.open).toBe(false);
    });

    it('closed by the person it stays closed, and opens again by them', () => {
      const {result} = open(true);
      act(() => result.current.close());
      expect(result.current.open).toBe(false);
      act(() => result.current.toggle());
      expect(result.current.open).toBe(true);
      act(() => result.current.toggle());
      expect(result.current.open).toBe(false);
    });

    it('a visit ends there', () => {
      const {result} = open(true);
      act(() => result.current.show('keys'));
      expect(result.current.view).toBe('keys');
      act(() => result.current.close());
      expect(result.current).toMatchObject({open: true, view: 'main'});
      expect(stored()).toBeNull();
    });

    it('also where the panel covers the page', () => {
      screenIs.cover = true;
      expect(open(true).result.current.open).toBe(true);
    });
  });

  it('survives an unreadable stored value', () => {
    localStorage.setItem('prumo:side-panel:u1:duplicates', 'garbage');
    expect(renderHook(() => useSidePanel('duplicates')).result.current.open).toBe(false);
  });

  it('goes to another page type without counting it as a chosen view', () => {
    const {result, rerender} = renderHook(({page}) => useSidePanel(page), {initialProps: {page: 'screening'}});
    act(() => result.current.show('setup'));
    const {chosen} = result.current;
    rerender({page: 'screening-record'});
    expect(result.current).toMatchObject({open: false, view: null, chosen});
  });

  describe('with a main view', () => {
    const KEY = 'prumo:side-panel:u1:screening-record';
    const record = () => renderHook(() => useSidePanel('screening-record', {start: 'criteria', openFirst: true}));
    /** What a reload shows. */
    const reloaded = () => {
      const {result, unmount} = record();
      const {open, view} = result.current;
      unmount();
      return {open, view};
    };

    it('first visit: open from 800, closed under it', () => {
      expect(reloaded()).toEqual({open: true, view: 'criteria'});
      screenIs.cover = true;
      expect(reloaded()).toEqual({open: false, view: 'criteria'});
      // Neither was a choice of the person.
      expect(localStorage.getItem(KEY)).toBeNull();
    });

    it('a choice to close it is remembered over the first visit', () => {
      const {result} = record();
      act(() => result.current.toggle());
      expect(reloaded()).toEqual({open: false, view: 'criteria'});
    });

    it('a record starts at Criteria whatever was open last', () => {
      localStorage.setItem(KEY, JSON.stringify({open: true, view: 'keys'}));
      expect(reloaded()).toEqual({open: true, view: 'criteria'});
      const {result} = record();
      act(() => result.current.show('setup'));
      expect(result.current).toMatchObject({open: true, view: 'setup'});
      expect(reloaded()).toEqual({open: true, view: 'criteria'});
    });

    it('Criteria open, Setup, then close: Criteria is back, also after a reload', () => {
      const {result} = record();
      act(() => result.current.show('setup'));
      act(() => result.current.show('keys'));
      act(() => result.current.close());
      expect(result.current).toMatchObject({open: true, view: 'criteria'});
      expect(reloaded()).toEqual({open: true, view: 'criteria'});
    });

    it('closed, Setup, then close: closed, also after a reload in between', () => {
      const {result} = record();
      act(() => result.current.close());
      act(() => result.current.show('setup'));
      expect(result.current).toMatchObject({open: true, view: 'setup'});
      expect(reloaded().open).toBe(false);
      act(() => result.current.close());
      expect(result.current).toMatchObject({open: false, view: 'criteria'});
    });

    it('the toggle closes a visit for good, and opens on Criteria', () => {
      const {result} = record();
      act(() => result.current.show('setup'));
      act(() => result.current.toggle());
      expect(result.current).toMatchObject({open: false, view: 'criteria'});
      expect(reloaded().open).toBe(false);
      act(() => result.current.toggle());
      expect(result.current).toMatchObject({open: true, view: 'criteria'});
      expect(reloaded().open).toBe(true);
    });

    it('choosing Criteria from a visit opens it', () => {
      const {result} = record();
      act(() => result.current.close());
      act(() => result.current.show('setup'));
      act(() => result.current.show('criteria'));
      expect(result.current).toMatchObject({open: true, view: 'criteria'});
      expect(reloaded().open).toBe(true);
    });
  });
});
