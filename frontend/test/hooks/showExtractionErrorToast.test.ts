import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('sonner', () => ({
  toast: {error: vi.fn(), success: vi.fn(), warning: vi.fn(), info: vi.fn()},
}));
vi.mock('@/lib/copy', () => ({
  t: (_ns: string, key: string) => key,
}));

import {toast} from 'sonner';

import {showExtractionErrorToast} from '@/hooks/extraction/helpers/showExtractionErrorToast';
import {closeEngineProblem, useEngineProblemStore} from '@/stores/engineProblem';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('showExtractionErrorToast', () => {
  it('fires the mapped toast and reports it for a classified code', () => {
    const message = "The repeating section 'Final predictors' declares no entry key.";
    expect(showExtractionErrorToast('MISSING_ENTITY_KEY', message, 'p1')).toBe(true);
    expect(toast.error).toHaveBeenCalledWith('sectionExtractionErrorNoEntryKey', {
      description: message,
      duration: 8000,
    });
  });

  it.each([
    ['MISSING_API_KEY', 'MISSING_API_KEY'],
    ['LLM_ENDPOINT_UNAVAILABLE', 'LLM_ENDPOINT_UNAVAILABLE'],
  ] as const)('%s has a button that opens the explanation', (code, problem) => {
    closeEngineProblem();
    expect(showExtractionErrorToast(code, 'boom', 'p1')).toBe(true);
    const {action} = vi.mocked(toast.error).mock.calls[0][1] as unknown as {action: {label: string; onClick: () => void}};
    expect(action.label).toBe('whatToDo');
    expect(useEngineProblemStore.getState().asked).toBeNull();
    action.onClick();
    expect(useEngineProblemStore.getState().asked).toEqual({problem, projectId: 'p1'});
  });

  it('fires nothing for the generic code so the caller falls back', () => {
    expect(showExtractionErrorToast('EXTRACTION_FAILED', 'boom', 'p1')).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('fires nothing for a missing code', () => {
    expect(showExtractionErrorToast(null, 'boom', 'p1')).toBe(false);
    expect(toast.error).not.toHaveBeenCalled();
  });
});
