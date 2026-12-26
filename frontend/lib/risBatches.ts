/**
 * Cuts the records of a RIS file into the batches the import route takes. The cut
 * depends only on the file, so an import that goes on cuts at the same places.
 */
import {mapRisRecordToArticle, type ParsedRisRecord, type RisArticleRecord} from '@/lib/risParser';

const MAX_BATCH_RECORDS = 500;
const MAX_BATCH_BYTES = 8_000_000;
/** A record over this would not fit the route's body cap, even alone. */
const MAX_RECORD_BYTES = 15_000_000;

export interface RisBatch {
    /** Position of records[0] among the records sent. */
    firstIndex: number;
    records: RisArticleRecord[];
}

export interface RisBatchPlan {
    batches: RisBatch[];
    /** The records the batches hold, in order: sent[i] has position i. */
    sent: ParsedRisRecord[];
    tooLarge: ParsedRisRecord[];
}

export function planRisBatches(records: ParsedRisRecord[]): RisBatchPlan {
    const batches: RisBatch[] = [];
    const sent: ParsedRisRecord[] = [];
    const tooLarge: ParsedRisRecord[] = [];
    const encoder = new TextEncoder();
    // The JSON of the open batch: its brackets, its records and their commas.
    let bytes = 0;

    for (const parsed of records) {
        const record = mapRisRecordToArticle(parsed);
        const size = encoder.encode(JSON.stringify(record)).length;
        if (size > MAX_RECORD_BYTES) {
            tooLarge.push(parsed);
            continue;
        }
        let batch = batches.at(-1);
        if (!batch || batch.records.length === MAX_BATCH_RECORDS || bytes + size + 1 > MAX_BATCH_BYTES) {
            batch = {firstIndex: sent.length, records: []};
            batches.push(batch);
            bytes = 1;
        }
        batch.records.push(record);
        sent.push(parsed);
        bytes += size + 1;
    }

    return {batches, sent, tooLarge};
}
