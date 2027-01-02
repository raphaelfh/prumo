import { createContext, useContext, type ReactNode } from 'react';
import type { ExtractionRunStage } from '@/types/ai-extraction';
import type { UserRole } from '@/lib/comparison/permissions';

type RunKind = 'extraction' | 'qa';

interface TransitionBase {
  to: string;
  label: string;
  /** What a phone shows of a label that leaves the status no room; assistive technology reads `label`. */
  narrowLabel?: string;
  onAdvance: () => void | Promise<void>;
}

export type StageTransition =
  | (TransitionBase & { tooltip?: string; gate: { ok: true } })
  | (TransitionBase & {
      /** `reason` says what is missing and how much; it is the tooltip and the toast. */
      gate: { ok: false; reason: string };
    });

export interface RunHeaderValue {
  kind: RunKind;
  stage: ExtractionRunStage | null;
  isRevision: boolean;
  /** Omitted until the caller's role is known. */
  role?: UserRole;
  /** Nobody else works on this article: no word about the others, or about comparing. */
  alone: boolean;
  /** This run keeps the others' answers from the caller: never once it is published. */
  isBlind: boolean;
  canReveal: boolean;
  onReveal?: () => void;
  progress: { completed: number; total: number };
  reviewers: {
    /** Everybody who answered, somebody who then left the project too: one dot each. */
    count: number;
    /** Whom the run waits for. */
    expected: number;
    /** How many of those answered. Null: not for the caller to know, or nobody else to wait for. */
    answered: number | null;
    /** Diverging fields without a consensus decision. */
    unresolved: number;
    /** What stands between the run and publishing: those, and required fields nobody answered. */
    toResolve: number;
    /** How many of those finished (extract stage). Omitted when N/A or not known yet. */
    ready?: number;
  };
  transition: StageTransition | null;
  submitting?: boolean;
  onJumpToDivergence?: () => void;
}

const RunHeaderCtx = createContext<RunHeaderValue | null>(null);

export function RunHeaderProvider({ value, children }: { value: RunHeaderValue; children: ReactNode }) {
  return <RunHeaderCtx.Provider value={value}>{children}</RunHeaderCtx.Provider>;
}

export function useRunHeader(): RunHeaderValue {
  const ctx = useContext(RunHeaderCtx);
  if (!ctx) throw new Error('useRunHeader must be used within <RunHeader>');
  return ctx;
}
