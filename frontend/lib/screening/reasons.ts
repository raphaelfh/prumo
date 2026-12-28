/**
 * The reasons of a full-text exclusion, as the question lists them. The server gives them in order
 * and what is sent is always its text; here they get their numbers and the heading they stand under.
 */
import type {ScreeningCriteria} from '@/components/screening/title/CriteriaView';

/** A reason in use on the record, and in words by whom: "You", "Ana", or that it is the current one. */
export interface GivenReason {
  reason: string;
  by: string;
}

/** What the server puts before an inclusion criterion that is not met. */
export const NOT_MET = 'Not met: ';
const OTHER = 'Other';
/** The server cuts a reason to the limit of an answer. */
const MAX_REASON_CHARS = 1000;

/** Every reason the question lists, in the order of its numbers: those in use that left the protocol come last. */
export function listedReasons(reasons: readonly string[], given: readonly GivenReason[]): string[] {
  return [...new Set([...reasons, ...given.map(({reason}) => reason)])];
}

export interface ReasonGroup {
  under: 'include' | 'exclude' | 'usual' | 'other' | 'gone';
  /** Criteria that are no reason to pick. */
  lines: string[];
  rows: {number: number; reason: string}[];
}

export function reasonGroups(
  criteria: ScreeningCriteria,
  reasons: readonly string[],
  given: readonly GivenReason[],
): ReasonGroup[] {
  const usual = criteria.exclusion.length === 0;
  const isOffered = (criterion: string) => {
    const whole = NOT_MET + criterion;
    return reasons.some((reason) => reason === whole || (reason.length >= MAX_REASON_CHARS && whole.startsWith(reason)));
  };
  const groups: ReasonGroup[] = [
    {under: 'include', lines: criteria.inclusion.filter((criterion) => !isOffered(criterion)), rows: []},
    {under: usual ? 'usual' : 'exclude', lines: [], rows: []},
    {under: 'other', lines: [], rows: []},
    {under: 'gone', lines: [], rows: []},
  ];
  const [include, exclude, other, gone] = groups;
  listedReasons(reasons, given).forEach((reason, at) => {
    let group = exclude;
    if (at >= new Set(reasons).size) group = gone;
    else if (reason.startsWith(NOT_MET)) group = include;
    else if (reason === OTHER && !usual) group = other;
    group.rows.push({number: at + 1, reason});
  });
  return groups.filter(({lines, rows}) => lines.length + rows.length > 0);
}
