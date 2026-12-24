import {describe, expect, it} from 'vitest';

import {planRisBatches} from '@/lib/risBatches';
import {mapRisRecordToArticle, type ParsedRisRecord} from '@/lib/risParser';

/** A record whose JSON weighs a little over `padding` bytes: N1 is only in ris_fields. */
const record = (line: number, padding = 0): ParsedRisRecord => ({
  line,
  fields: {TY: ['JOUR'], TI: [`Study ${line}`], N1: ['x'.repeat(padding)]},
});

describe('planRisBatches', () => {
  it('cuts at 500 records', () => {
    const records = Array.from({length: 1200}, (_, i) => record(i + 1));

    const {batches, sent, tooLarge} = planRisBatches(records);

    expect(batches.map((b) => b.firstIndex)).toEqual([0, 500, 1000]);
    expect(batches.map((b) => b.records.length)).toEqual([500, 500, 200]);
    expect(batches[1].records[0]).toEqual(mapRisRecordToArticle(records[500]));
    expect(sent).toEqual(records);
    expect(tooLarge).toEqual([]);
  });

  it('cuts at 8,000,000 bytes, in order, losing none', () => {
    const records = Array.from({length: 20}, (_, i) => record(i + 1, 1_000_000));

    const {batches} = planRisBatches(records);

    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) {
      expect(new TextEncoder().encode(JSON.stringify(batch.records)).length).toBeLessThanOrEqual(8_000_000);
    }
    expect(batches.flatMap((b) => b.records.map((r) => r.title))).toEqual(records.map((_, i) => `Study ${i + 1}`));
    expect(batches.map((b) => b.firstIndex)).toEqual([0, 7, 14]);
  });

  it('sends a record over the batch size alone', () => {
    const {batches} = planRisBatches([record(1), record(2, 9_000_000), record(3)]);

    expect(batches.map((b) => [b.firstIndex, b.records.length])).toEqual([[0, 1], [1, 1], [2, 1]]);
  });

  it('leaves out a record over 15,000,000 bytes and gives its position to the next', () => {
    const records = [record(1), record(2, 15_000_001), record(3)];

    const {batches, sent, tooLarge} = planRisBatches(records);

    expect(tooLarge).toEqual([records[1]]);
    expect(sent).toEqual([records[0], records[2]]);
    expect(batches).toHaveLength(1);
    expect(batches[0].records.map((r) => r.title)).toEqual(['Study 1', 'Study 3']);
  });
});
