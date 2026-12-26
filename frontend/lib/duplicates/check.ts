/** What the state of a project's duplicate check means to the screen. */
import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';

export function checkOnItsWay(check: DuplicateCheckRead): boolean {
  return check.status === 'pending' || check.status === 'running';
}

/** No check has run on today's rules, and none is on its way. */
export function checkDue(check: DuplicateCheckRead): boolean {
  return check.status === 'never' || (check.outdated && !checkOnItsWay(check));
}

/** A check ended between two reads, whether or not the first saw it on its way. */
export function checkEnded(before: DuplicateCheckRead, now: DuplicateCheckRead): boolean {
  return (checkOnItsWay(before) && !checkOnItsWay(now)) || before.finished_at !== now.finished_at;
}
