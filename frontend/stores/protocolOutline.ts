/**
 * What the protocol page tells the sidebar, which is drawn above it: the section being read and how
 * many needed fields each one still has. Empty while no protocol page is open.
 */
import {create} from 'zustand';

import type {ProtocolSectionId} from '@/lib/protocol/fields';

interface ProtocolOutline {
  /** The section on screen; null while the document is not. */
  active: ProtocolSectionId | null;
  /** Null while nothing is loaded, and on the start box. */
  left: Record<ProtocolSectionId, number> | null;
}

export const useProtocolOutline = create<ProtocolOutline>(() => ({active: null, left: null}));
