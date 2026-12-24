import {describe, expect, it} from 'vitest';

import {announcesFrames, isUnconfirmed, offersType, waitingSlots} from '@/lib/protocol/frames';
import {previousRead, protocolRead, protocolReadWith} from '@/test/helpers/protocolFixtures';

const old = protocolReadWith({review_type: 'interventional'}, {review_type_chosen: false});

describe('frames', () => {
  it('the new API announces the frames, chosen or not; the previous one does not', () => {
    expect(announcesFrames(protocolRead())).toBe(true);
    expect(announcesFrames(protocolReadWith({review_type: 'diagnostic'}))).toBe(true);
    expect(announcesFrames(previousRead())).toBe(false);
  });

  it('offers scoping only when the slice is announced, and every other type always', () => {
    expect(offersType(protocolRead(), 'scoping')).toBe(true);
    expect(offersType(previousRead(), 'scoping')).toBe(false);
    expect(offersType(previousRead(), 'other')).toBe(true);
  });

  it('names the waiting elements of the read, and none for the previous API', () => {
    expect(waitingSlots(protocolRead({more_slots: ['comparator_models', 'outcomes', 'timing']}))).toEqual(['comparator_models', 'outcomes', 'timing']);
    expect(waitingSlots(previousRead())).toEqual([]);
  });

  it('a type is unconfirmed only when it is stored and nobody chose it', () => {
    expect(isUnconfirmed(old)).toBe(true);
    expect(isUnconfirmed(protocolReadWith({review_type: 'interventional'}))).toBe(false);
    // no type stored: there is nothing to confirm
    expect(isUnconfirmed(protocolRead())).toBe(false);
    expect(isUnconfirmed(previousRead({document: old.document}))).toBe(false);
  });
});
