/** The query PubMed's row offers to run: the protocol's when it holds one of this project, else the strategy in Search. */
import type {SearchRow} from '@/services/searchService';
import type {ProtocolQueryRead, StrategyRead} from '@/services/strategyService';

export interface QueryOnOffer {
  from: 'protocol' | 'working';
  /** The text as the server returned it: this is what runs. */
  query: string;
  version: number;
  savedAt: string | null;
}

/** A search of PubMed that counts: while there is one, nothing is on offer. */
export const isLivePubmed = ({source, withdrawn_at}: SearchRow): boolean => source === 'pubmed' && withdrawn_at === null;

export function queryOnOffer(read: ProtocolQueryRead | null, working: StrategyRead | null): QueryOnOffer | null {
  if (read?.origin === 'saved' && read.query_text !== null && read.strategy_version !== null) {
    return {from: 'protocol', query: read.query_text, version: read.strategy_version, savedAt: read.saved_at};
  }
  // A strategy with no term yet has nothing to run.
  if (!working?.query_text.trim()) return null;
  return {from: 'working', query: working.query_text, version: working.row_version, savedAt: null};
}
