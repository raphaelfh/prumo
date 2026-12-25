/** The search strategy of a project. Same contract as `searchService`: `ErrorResult<T>`. */
import {apiClient} from '@/integrations/api/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';
import type {components} from '@/types/api/schema';

export type StrategyPageRead = components['schemas']['StrategyPageRead'];
export type StrategyRead = components['schemas']['StrategyRead'];
type StrategySave = components['schemas']['StrategySave'];

const url = (projectId: string) => `/api/v1/projects/${projectId}/search-strategy`;

export function fetchStrategy(projectId: string): Promise<ErrorResult<StrategyPageRead>> {
  return toResult(() => apiClient<StrategyPageRead>(url(projectId)), 'strategyService.fetchStrategy');
}

export function saveStrategy(projectId: string, body: StrategySave): Promise<ErrorResult<StrategyRead>> {
  return toResult(
    () => apiClient<StrategyRead>(url(projectId), {method: 'PUT', body}),
    'strategyService.saveStrategy',
  );
}
