import { createContext, useContext, type ReactNode } from 'react';
import type { ExtractionRunStage } from '@/types/ai-extraction';
import type { UserRole } from '@/lib/comparison/permissions';

type RunKind = 'extraction' | 'qa';

export type StageTransition =
  | { to: string; label: string; tooltip?: string; gate: { ok: true }; onAdvance: () => void | Promise<void> }
  | {
      to: string;
      label: string;
      /** `reason` says what is missing and how much; it is the tooltip and the toast. */
      gate: { ok: false; reason: string };
      onAdvance: () => void | Promise<void>;
    };

export interface RunHeaderValue {
  kind: RunKind;
  stage: ExtractionRunStage | null;
  isRevision: boolean;
  /** Omitted until the caller's role is known. */
  role?: UserRole;
  /** Nobody else works on this article: no word about the others, or about comparing. */
  alone: boolean;
  isBlind: boolean;
  canReveal: boolean;
  onReveal?: () => void;
  progress: { completed: number; total: number; pct: number };
  reviewers: {
    count: number;
    required: number;
    /** Diverging fields without a consensus decision. */
    unresolved: number;
    /** What stands between the run and publishing: those, and required fields nobody answered. */
    toResolve: number;
    /** "N/M reviewers ready" advisory count (extract stage). Omitted when N/A or not known yet. */
    ready?: number;
    readyTotal?: number;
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
