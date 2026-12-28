/** What the Key terms view shows and does, on a record as on the home: the same in both. */
import type {UseQueryResult} from '@tanstack/react-query';

import {useAuth} from '@/contexts/AuthContext';
import {useHomeTerms} from '@/hooks/screening/useKeyTerms';
import {useTermWrites, type TermsPlace} from '@/hooks/screening/useTermWrites';
import {rowsOf, type CriterionRow} from '@/lib/screening/termMarks';
import {rememberTarget, useLastTarget} from '@/lib/screening/termSettings';
import {targetValue, termTargets, type TermTarget} from '@/lib/screening/termTargets';
import type {KeyTermsRead} from '@/services/keyTermsService';

const HOME: TermsPlace = {assignmentId: null, key: 'home', isAnswered: true};

interface TermPanelOptions {
  projectId: string;
  /** Null while the record is on its way. */
  place: TermsPlace | null;
  query: Pick<UseQueryResult<KeyTermsRead>, 'data' | 'isError' | 'refetch'>;
  /** The criteria as the page numbers them; left out, as the terms have them. */
  rows?: readonly CriterionRow[];
}

export function useTermPanel({projectId, place, query: {data, isError, refetch}, rows}: TermPanelOptions) {
  const userId = useAuth().user?.id ?? '';
  const {withMine, add, ...writes} = useTermWrites(projectId, place);
  const read = data && withMine(data);
  const numbered = rows ?? (read ? rowsOf(read) : []);
  return {
    ...writes,
    /** The address of what shows here. */
    place: place && {...place, projectId},
    /** Changes with the record and with its answer. */
    placeKey: place?.key ?? null,
    /** Undefined until it is read. */
    read,
    isUnread: isError && !data,
    reload: () => void refetch(),
    rows: numbered,
    /** Empty where the person adds nothing. */
    targets: read?.can_add ? termTargets(numbered, read) : [],
    /** What the last term was added to: it is chosen already for the next one. */
    lastTarget: useLastTarget(userId, projectId),
    add: (text: string, target: TermTarget) => {
      rememberTarget(userId, projectId, targetValue(target));
      add(text, target);
    },
  };
}

export type TermPanel = ReturnType<typeof useTermPanel>;

/** Where no record is open. `enabled`: something on the page shows them. */
export function useHomePanel(projectId: string, enabled: boolean): TermPanel {
  return useTermPanel({projectId, place: HOME, query: useHomeTerms(projectId, enabled)});
}
