/**
 * What a list in Extraction or Quality shows: `?scope=` + the included read,
 * resolved to one effective scope, or a loading/error state. Default (no or an
 * invalid `?scope=`): `included` when the resolver returns at least one id,
 * else `all`; unconfigured screening is always `all`. `?scope=external` holds
 * only while the project has an external selection (the included read carries
 * the count); without one it falls back to the default instead of an empty list.
 */
import {useSearchParams} from 'react-router';

import {useArticleScopeQuery} from '@/hooks/shared/useArticleScopeQuery';
import {parseScopeParam, SCOPE_PARAM, type ListScope} from '@/lib/scope';

export type ScopeSelection =
  | {status: 'loading'}
  | {status: 'error'; error: Error; forbidden: boolean; canShowAll: boolean; retry: () => void; showAll: () => void}
  | {
      status: 'ready';
      scope: ListScope;
      /** The scope the URL asked for, null when it named none. */
      requested: ListScope | null;
      unconfigured: boolean;
      count: number;
      /** Active external selections, overlaps included: the selector offers the option above zero. */
      externalSelected: number;
      awaitingFullText: number;
      setScope: (scope: ListScope) => void;
    };

export function useScopeSelection(projectId: string): ScopeSelection {
  const [params, setParams] = useSearchParams();
  const requested = parseScopeParam(params.get(SCOPE_PARAM));
  const included = useArticleScopeQuery(projectId, 'included');
  const unconfigured = included.data?.screening === 'unconfigured';
  const externalSelected = included.data?.external_selected ?? 0;
  const effective: ListScope | null =
    requested === 'all'
      ? 'all'
      : requested === 'external' && externalSelected > 0
        ? 'external'
        : unconfigured
          ? 'all'
          : included.data === undefined
            ? null
            : (requested === 'included' || included.data.count > 0 ? 'included' : 'all');
  const all = useArticleScopeQuery(projectId, 'all', {enabled: effective === 'all'});
  const external = useArticleScopeQuery(projectId, 'external', {enabled: effective === 'external'});

  const setScope = (next: ListScope) =>
    setParams(
      (prev) => {
        const nextParams = new URLSearchParams(prev);
        nextParams.set(SCOPE_PARAM, next);
        return nextParams;
      },
      {replace: true},
    );
  const failed = (error: Error, retry: () => unknown, canShowAll: boolean): ScopeSelection => {
    const status = (error as {status?: number}).status;
    const forbidden = status === 403 || status === 404;
    return {
      status: 'error',
      error,
      forbidden,
      canShowAll: canShowAll && !forbidden,
      retry: () => void retry(),
      showAll: () => setScope('all'),
    };
  };

  if (effective === null) {
    return included.isError ? failed(included.error, included.refetch, true) : {status: 'loading'};
  }
  const read = effective === 'all' ? all : effective === 'external' ? external : included;
  if (read.data === undefined) {
    return read.isError ? failed(read.error, read.refetch, effective !== 'all') : {status: 'loading'};
  }
  return {
    status: 'ready',
    scope: effective,
    requested,
    unconfigured,
    count: read.data.count,
    externalSelected,
    awaitingFullText: included.data?.awaiting_full_text ?? 0,
    setScope,
  };
}
