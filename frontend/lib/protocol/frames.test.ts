import {describe, expect, it} from 'vitest';

import {announcesFrames, announcesQueries, announcesTexts, isUnconfirmed, offersType, waitingSlots} from '@/lib/protocol/frames';
import {previousRead, protocolRead, protocolReadWith, readBeforeQueries, readBeforeTexts} from '@/test/helpers/protocolFixtures';

const old = protocolReadWith({review_type: 'interventional'}, {review_type_chosen: false});

describe('frames', () => {
  it('the new API announces the frames, chosen or not; the previous one does not', () => {
    expect(announcesFrames(protocolRead())).toBe(true);
    expect(announcesFrames(protocolReadWith({review_type: 'diagnostic'}))).toBe(true);
    expect(announcesFrames(previousRead())).toBe(false);
  });

  it('the planned use of AI is announced by its key, empty or not, and by nothing else', () => {
    expect(announcesTexts(protocolRead())).toBe(true);
    expect(announcesTexts(protocolReadWith({'protocol_metadata.planned_ai_use': 'Screening'}))).toBe(true);
    // the API of the frames, before this slice
    expect(announcesTexts(readBeforeTexts())).toBe(false);
    expect(announcesFrames(readBeforeTexts())).toBe(true);
    expect(announcesTexts(previousRead())).toBe(false);
  });

  it('the queries by database are announced by their key, empty or not, and by nothing else', () => {
    expect(announcesQueries(protocolRead())).toBe(true);
    expect(announcesQueries(readBeforeTexts())).toBe(true);
    expect(announcesQueries(readBeforeQueries())).toBe(false);
    expect(announcesTexts(readBeforeQueries())).toBe(true);
    expect(announcesQueries(previousRead())).toBe(false);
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
