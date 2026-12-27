/** A limit being written, and what it is written over: one that somebody else changed since is never replaced unseen. */
import {hashKey} from '@tanstack/react-query';

import type {BlocksStrategy} from '@/lib/search/strategyDocument';
import type {StrategyRead} from '@/services/strategyService';

export type Limits = NonNullable<BlocksStrategy['limits']>;
type Limit = Limits[keyof Limits];

/** The limit a person began to write over, and the version of the strategy that had it. */
export interface Over {
  limit: string;
  saved: StrategyRead | null;
}

export const overOf = (limit: Limit, saved: StrategyRead | null): Over => ({limit: hashKey([limit ?? null]), saved});

/** The `from` of the edit that writes it: the older version where the limit has changed since, so that the save meets a conflict. */
export const writtenFrom = (over: Over, now: Limit): StrategyRead | null | undefined =>
  over.limit === overOf(now, null).limit ? undefined : over.saved;
