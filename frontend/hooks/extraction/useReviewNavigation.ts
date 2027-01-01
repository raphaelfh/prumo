import {useState} from 'react';
import {nextGap, type FormQuestion} from '@/lib/runs/nextGap';

export interface ReviewCoordinate {instanceId: string; fieldId: string}
export interface ReviewQuestion extends FormQuestion {
  allowsNoInformation?: boolean;
  /** Its entry is the one on screen. */
  shown: boolean;
  /** The AI found nothing for it, and this person has not answered it. */
  needsLook: boolean;
}
export function sameReviewCoordinate(a: ReviewCoordinate | null, b: ReviewCoordinate | null): boolean {
  return !!a && !!b && a.instanceId === b.instanceId && a.fieldId === b.fieldId;
}

/**
 * Which question the reviewer is on, over every entry of the form. Question
 * state is independent from disclosure and asynchronous job completion.
 * `onNavigate` brings a question on screen, opening its entry when needed.
 */
export function useReviewNavigation({rows, scope, onNavigate}: {
  rows: ReviewQuestion[];
  scope: string;
  onNavigate?: (row: ReviewQuestion) => void;
}) {
  const [state, setState] = useState({scope, current: null as ReviewCoordinate | null, open: null as ReviewCoordinate | null, focused: false});
  const onScreen = (coordinate: ReviewCoordinate | null) => rows.find(row => row.shown && sameReviewCoordinate(row, coordinate)) ?? null;
  const sameScope = state.scope === scope;
  // Where the reviewer has been; after another entry is opened, the same question in it.
  const visited = sameScope && state.current
    ? onScreen(state.current) ?? rows.find(row => row.shown && row.fieldId === state.current?.fieldId) ?? null
    : null;
  const current = visited ?? rows.find(row => row.shown) ?? null;
  const open = sameScope ? onScreen(state.open) : null;
  const focused = sameScope && state.focused && (!state.current || !!onScreen(state.current));
  if (!sameScope || !sameReviewCoordinate(state.current, visited) && (state.current || visited) || (state.open && !open)) {
    setState({scope, current: visited, open, focused});
  }
  const index = rows.findIndex(row => sameReviewCoordinate(row, current));
  const previousRow = index > 0 ? rows[index - 1] : undefined;
  const activate = (row: ReviewCoordinate) => setState(previous => ({...previous, scope, current: row, open: focused ? row : previous.open}));
  const select = (row: ReviewQuestion) => {
    activate(row);
    onNavigate?.(row);
  };
  return {
    current, open, focused,
    canPrevious: !!previousRow, canNext: nextGap(rows, visited) !== null,
    activate,
    previous: () => {if (previousRow) select(previousRow);},
    /** Goes to the next gap: an empty question, the required ones first, or what `isGap` looks for. */
    next: (isGap?: (row: ReviewQuestion) => boolean) => {
      const gap = nextGap(rows, visited, isGap);
      if (gap) select(gap);
    },
    toggleFocus: () => {if (current) setState(previous => ({...previous, scope, current, focused: !focused, open: !focused ? current : previous.open}));},
    toggleDisclosure: (row: ReviewCoordinate) => setState(previous => ({...previous, scope, open: sameReviewCoordinate(open, row) ? null : row})),
  };
}
