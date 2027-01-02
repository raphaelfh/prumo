/** The strategy whose concepts the register panel offers: the protocol's when it holds one of this project, else the one in Search. */
import type {SourcesRead} from '@/hooks/protocol/useProtocolQuery';
import type {Freshness} from '@/hooks/search/useFreshSources';
import type {StrategyReading} from '@/hooks/search/useStrategyRead';
import type {StrategyRead} from '@/services/strategyService';

export interface RegisterReading {
  reading: StrategyReading;
  from: 'protocol' | 'working';
  /** Check and Run are off: what the protocol holds is asked again, or could not be read. */
  held: boolean;
}

export function registerReading(
  sources: SourcesRead,
  state: Freshness,
  working: StrategyReading,
  ask: () => void,
): RegisterReading {
  const held = state !== 'fresh';
  const reload = () => {
    // First: it asks for the list of searches too, and the last to ask is the one waited for.
    const own = working.reload();
    ask();
    return own;
  };
  const {read} = sources;
  // Nobody knows yet whose concepts they are: none is shown.
  if (read === null) {
    const nothing = {page: undefined, document: null, saved: null, unsaved: false};
    return {reading: {...nothing, loadError: sources.error, reload}, from: 'working', held};
  }
  if (read.origin !== 'saved' || read.document === null || read.strategy_version === null) {
    return {reading: {...working, reload}, from: 'working', held};
  }
  const saved: StrategyRead = {
    row_version: read.strategy_version,
    document: read.document,
    query_text: read.query_text ?? '',
    updated_at: read.saved_at ?? '',
    updated_by_name: read.saved_by_name,
    protocol_fields: read.written ?? {},
  };
  return {
    reading: {
      // It waits for nothing of the strategy in Search. Only who may review opens the panel.
      page: {strategy: saved, concepts: [], keywords: [], can_review: true},
      loadError: null,
      reload,
      document: read.document,
      saved,
      unsaved: false,
    },
    from: 'protocol',
    held,
  };
}
