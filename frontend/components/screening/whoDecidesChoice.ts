/**
 * What the person chose in Who decides and has not saved. Every view of Screening has its own Setup, or none:
 * the choice outlives them, and is asked about wherever the person leaves Screening from.
 */
import {createContext, useContext, useEffect, useState, type Dispatch, type SetStateAction} from 'react';
import {useLocation} from 'react-router';

import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import {staysInSection} from '@/lib/projectSection';
import type {ScreeningPolicyChange} from '@/services/screeningService';
import type {SaveOutcome} from '@/stores/leaveGuard';

interface Choice {
  picked: Partial<ScreeningPolicyChange>;
  /** The tick of the AI, and AI first; null while not touched. */
  ai: boolean | null;
  aiFirst: boolean | null;
}

export const NO_CHOICE: Choice = {picked: {}, ai: null, aiFirst: null};

interface KeptChoice {
  choice: Choice;
  setChoice: Dispatch<SetStateAction<Choice>>;
  /** The form goes: does it leave something unsaved behind? */
  setLeftBehind: (isUnsaved: boolean) => void;
}

export const WhoDecidesChoiceContext = createContext<KeptChoice | null>(null);

function useGuard(unsaved: boolean, save?: () => Promise<SaveOutcome>): void {
  const {pathname} = useLocation();
  useLeaveGuard(unsaved, (to) => staysInSection(to, pathname, 'screening'), {save});
}

/** For the tab that holds the views. The form asks itself while it is there: only it can save. */
export function useKeptChoice(): KeptChoice {
  const [choice, setChoice] = useState(NO_CHOICE);
  const [isLeftBehind, setLeftBehind] = useState(false);
  // A save under way can still store it after the form went.
  useGuard(isLeftBehind && choice !== NO_CHOICE);
  return {choice, setChoice, setLeftBehind};
}

/** For the form. Where there is one view only, it keeps the choice itself. */
export function useWhoDecidesChoice(): KeptChoice {
  const [choice, setChoice] = useState(NO_CHOICE);
  const kept = useContext(WhoDecidesChoiceContext);
  return kept ?? {choice, setChoice, setLeftBehind: ignore};
}
const ignore = () => undefined;

/** For the form: `save` is left out while the save needs the person. */
export function useGuardChoice({setLeftBehind}: KeptChoice, unsaved: boolean, save?: () => Promise<SaveOutcome>): void {
  useGuard(unsaved, save);
  useEffect(() => {
    setLeftBehind(false);
    return () => setLeftBehind(unsaved);
  }, [unsaved, setLeftBehind]);
}
