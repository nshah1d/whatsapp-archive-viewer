import { LIMITS, invariant } from './limits.js';
/**
 * Combines parsed sources into one ordered conversation. Without `merge`, every record is
 * kept. With `merge`, overlapping exports of one conversation are joined: the kth identical
 * record (same time, precision, sender, kind and text) in one source coalesces with the kth
 * in another, so the overlap shows once while a message genuinely repeated inside a single
 * export keeps every occurrence. Records with attachments or omitted-media markers are never
 * coalesced, because the same filename or marker does not prove the same file.
 * @param {{source: object, records: object[]}[]} parsed
 * @param {{merge?: boolean}} [options]
 * @returns {{records: object[], inputRecords: number, coalesced: number, merge: boolean, policy: string}}
 * @throws {ChronicleError} RECORD_LIMIT or DUPLICATE_SOURCE.
 */
export function reconcile(parsed, { merge = false } = {}) {
    const sources = [...parsed].sort((a, b) => a.source.id < b.source.id ? -1 : a.source.id > b.source.id ? 1 : 0);
    const total = sources.reduce((n, s) => n + s.records.length, 0);
    invariant(total <= LIMITS.records, 'RECORD_LIMIT', 'The selected conversation exceeds one million source records.');
    invariant(new Set(sources.map(s => s.source.id)).size === sources.length, 'DUPLICATE_SOURCE', 'A source was selected more than once.');
    let records = [], coalesced = 0;
    if (!merge || sources.length < 2)
        records = sources.flatMap(s => s.records);
    else {
        const buckets = new Map();
        for (const { records: sourceRecords } of sources) {
            const occurrences = new Map();
            for (const record of sourceRecords) {
                if (record.attachments.length || record.mediaOmitted) {
                    records.push({ ...record, origins: [...record.origins] });
                    continue;
                }
                const key = JSON.stringify([record.wallTime, record.precision, record.sender, record.kind, record.text]);
                const occurrence = occurrences.get(key) || 0;
                occurrences.set(key, occurrence + 1);
                let bucket = buckets.get(key);
                if (!bucket) {
                    bucket = [];
                    buckets.set(key, bucket);
                }
                if (bucket[occurrence]) {
                    bucket[occurrence].origins.push(...record.origins);
                    coalesced++;
                }
                else {
                    const copy = { ...record, origins: [...record.origins] };
                    bucket[occurrence] = copy;
                    records.push(copy);
                }
            }
        }
    }
    // Explicit tie-breaks retain within-source order and make permutations reproducible.
    records.sort((a, b) => a.sortTime - b.sortTime || (a.origins[0].sourceId < b.origins[0].sourceId ? -1 : a.origins[0].sourceId > b.origins[0].sourceId ? 1 : 0) || a.ordinal - b.ordinal);
    return { records, inputRecords: total, coalesced, merge, policy: 'occurrence-exact-v1' };
}
