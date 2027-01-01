/**
 * The question a refused AI start leaves open: what is missing, and where to go on. Asked from
 * hooks, which draw nothing; `components/ai/EngineProblemDialog` draws it over whatever page it is.
 */
import {create} from 'zustand';

import {engineProblemOfCode, type EngineProblemCode} from '@/lib/ai/engineProblem';
import {t} from '@/lib/copy';

interface EngineProblemStore {
  asked: {problem: EngineProblemCode; projectId: string} | null;
}

export const useEngineProblemStore = create<EngineProblemStore>(() => ({asked: null}));

/** Opens the explanation when the code is about the AI engine; false when it is about something else. */
export function explainEngineProblem(code: string | null | undefined, projectId: string): boolean {
  const problem = engineProblemOfCode(code);
  if (problem === null) return false;
  useEngineProblemStore.setState({asked: {problem, projectId}});
  return true;
}

/** For a toast about a run that stopped: a button that opens the explanation; none when there is nothing to explain. */
export const engineProblemAction = (code: string | null | undefined, projectId: string) =>
  engineProblemOfCode(code) === null
    ? undefined
    : {label: t('aiKey', 'whatToDo'), onClick: () => explainEngineProblem(code, projectId)};

export const closeEngineProblem = () => useEngineProblemStore.setState({asked: null});
