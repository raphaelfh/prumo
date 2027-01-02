/**
 * The answers somebody writes in consensus and has not used yet, by `coordKey`. They live above the
 * table, so a filter, a colleague's answer or a refused save never takes the text away, and the leave
 * guard asks before the person does.
 */
import { useState } from 'react';

import type { ComparisonField } from '@/components/runs/RunReviewerComparison';
import { useLeaveGuard } from '@/hooks/useLeaveGuard';
import { sameAnswer } from '@/lib/runs/valueEquality';

interface Written {
  /** Form-shaped, as `FieldValueEditor` emits it. */
  value: unknown;
  rationale: string;
}

interface Opening extends Written {
  /** The consensus decision that stood then, null for an open question. */
  seen: string | null;
}

export interface ConsensusDraft extends Written {
  /** The question, for a place where its row is not on screen. */
  question: string;
  field: ComparisonField;
  /** What the editor opened with. */
  from: Opening;
}

const isTyped = ({ value, rationale, from }: ConsensusDraft) =>
  !sameAnswer(from.value, value) || rationale.trim() !== from.rationale.trim();

const without = (open: Record<string, ConsensusDraft>, key: string) =>
  Object.fromEntries(Object.entries(open).filter(([other]) => other !== key));

export interface ConsensusDrafts {
  /** Every open editor, typed in or not. */
  open: Readonly<Record<string, ConsensusDraft>>;
  /** The ones that hold text of the person. */
  typed: readonly string[];
  start: (key: string, question: string, field: ComparisonField, from: Opening) => void;
  change: (key: string, written: Partial<Written>) => void;
  close: (key: string) => void;
  clear: () => void;
}

export function useConsensusDrafts(): ConsensusDrafts {
  const [open, setOpen] = useState<Record<string, ConsensusDraft>>({});
  const typed = Object.keys(open).filter((key) => isTyped(open[key]));
  useLeaveGuard(typed.length > 0, () => false, {
    // A sign-out may fail, and the text is still on the page then.
    confirmed: (to) => { if (to !== null) setOpen({}); },
  });
  return {
    open,
    typed,
    start: (key, question, field, from) => setOpen((prev) => ({ ...prev, [key]: { value: from.value, rationale: from.rationale, question, field, from } })),
    change: (key, written) => setOpen((prev) => (key in prev ? { ...prev, [key]: { ...prev[key], ...written } } : prev)),
    close: (key) => setOpen((prev) => without(prev, key)),
    clear: () => setOpen({}),
  };
}
