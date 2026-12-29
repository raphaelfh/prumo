/**
 * A press that writes, and leads to another view once the server has answered. By then the person may have
 * asked for another page: the step is taken only from the address where it was pressed (`useOwnRedirect`).
 */
import {useEffect} from 'react';
import {useLocation} from 'react-router';

import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {useOwnRedirect} from '@/hooks/useOwnRedirect';
import {useScreeningStep} from '@/stores/screeningStep';

/** For the control: what it gives is called with the answer. */
export function useStepAfterAnswer() {
  const {key} = useLocation();
  return (view: string, state?: unknown) => useScreeningStep.setState({step: {from: key, view, state}});
}

/** For the tab, which outlives its views: takes the steps. */
export function useTakeSteps() {
  const {key} = useLocation();
  const go = useScreeningGo();
  const step = useScreeningStep((held) => held.step);
  const isHere = step?.from === key;
  useOwnRedirect(isHere, () => {
    drop();
    if (step) go(step.view, {}, {state: step.state});
  });
  // The person has gone on: coming back does not take it.
  useEffect(() => {
    if (step && !isHere) drop();
  }, [step, isHere]);
  useEffect(() => drop, []);
}

const drop = () => useScreeningStep.setState({step: null});
