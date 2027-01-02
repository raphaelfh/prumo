import {describe, expect, it} from 'vitest';

import {announcesQueries, isUnconfirmed, waitingSlots} from '@/lib/protocol/frames';
import {protocolRead, protocolReadWith, readBeforeQueries} from '@/test/helpers/protocolFixtures';

describe('frames', () => {
  it('the queries by database are announced by their key, empty or not', () => {
    expect(announcesQueries(protocolRead())).toBe(true);
    expect(announcesQueries(readBeforeQueries())).toBe(false);
  });

  it('names the waiting elements of the read', () => {
    expect(waitingSlots(protocolRead({more_slots: ['comparator_models', 'outcomes', 'timing']}))).toEqual(['comparator_models', 'outcomes', 'timing']);
    expect(waitingSlots(protocolRead())).toEqual([]);
  });

  it('a type is unconfirmed only when it is stored and nobody chose it', () => {
    expect(isUnconfirmed(protocolReadWith({review_type: 'interventional'}, {review_type_chosen: false}))).toBe(true);
    expect(isUnconfirmed(protocolReadWith({review_type: 'interventional'}))).toBe(false);
    // no type stored: there is nothing to confirm
    expect(isUnconfirmed(protocolRead())).toBe(false);
  });
});
