import {create} from 'zustand';
import {persist} from 'zustand/middleware';

interface SidebarNestsState {
  /** Ids of the nested groups the person closed. */
  closed: string[];
  toggle: (id: string) => void;
}

/** Which nested groups of the sidebar are closed: one answer for the rail and the drawer, kept in this browser. */
export const useSidebarNests = create<SidebarNestsState>()(
  persist(
    (set) => ({
      closed: [],
      toggle: (id) =>
        set(({closed}) => ({closed: closed.includes(id) ? closed.filter((other) => other !== id) : [...closed, id]})),
    }),
    {name: 'prumo:sidebar:nests'},
  ),
);
