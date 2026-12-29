/**
 * What Setup knows of the panel it is in: whether it is on screen, and that somebody asked for the line of
 * the AI match. Closed it stays mounted, and must not ask the server for anything.
 */
import {createContext, useContext, useState} from 'react';

import type {SidePanelState} from '@/hooks/useSidePanel';

export const SETUP_VIEW = 'setup';

interface SetupPlace {
  isOpen: boolean;
  /** Grows each time the line is asked for. */
  lineAsked: number;
}

/** Outside a panel Setup is on screen. */
export const SetupPlaceContext = createContext<SetupPlace>({isOpen: true, lineAsked: 0});

export const useSetupPlace = () => useContext(SetupPlaceContext);

/** For the page that holds the panel. `place` goes to `SetupPlaceContext`, around the panel. */
export function useSetupPanel(panel: SidePanelState) {
  const [lineAsked, setLineAsked] = useState(0);
  return {
    place: {isOpen: panel.open && panel.view === SETUP_VIEW, lineAsked},
    openAtLine: () => {
      panel.show(SETUP_VIEW);
      setLineAsked((asked) => asked + 1);
    },
  };
}
