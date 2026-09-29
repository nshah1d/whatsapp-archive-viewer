import { LIMITS, invariant } from './limits.js';
import { publicSource } from './parser.js';
import { reconcile } from './reconcile.js';
import { search, mediaKind } from './search.js';
/** Clamps an integer into [min, max]; any other value becomes `fallback`. */
export const integer = (n, min, max, fallback = min) => Number.isInteger(n) ? Math.max(min, Math.min(max, n)) : fallback;
/**
 * One open conversation: its reconciled records, the attachment inventory of every source,
 * and the counts shown under Activity. Every query runs against the complete conversation,
 * and every result is a bounded page, so the interface never holds more than it shows.
 */
export class ArchiveEngine {
    /**
     * @param {{source: object, records: object[]}[]} parsed
     * @param {object[]} [descriptors] Source descriptors carrying each export's file inventory.
     * @param {{merge?: boolean}} [options]
     * @throws {ChronicleError} RECORD_LIMIT, DUPLICATE_SOURCE, FILES_LIMIT or PARTICIPANT_LIMIT.
     */
    constructor(parsed, descriptors = [], options = {}) {
        Object.assign(this, reconcile(parsed, options));
        this.sources = new Map(parsed.map(p => [p.source.id, p.source]));
        this.descriptors = new Map(descriptors.map(d => [d.id, d]));
        this.lastSearch = null;
        this.files = new Map();
        this.missingReferences = 0;
        for (const d of descriptors) {
            for (const f of d.files || []) {
                invariant(this.files.size < 100000, 'FILES_LIMIT', 'The selected exports exceed 100,000 attachment inventory entries. Open smaller source groups.');
                const key = JSON.stringify([d.id, f.name]);
                if (!this.files.has(key))
                    this.files.set(key, { ...f, sourceId: d.id, kind: mediaKind(f.name), references: 0, firstIndex: null });
            }
        }
        // A filename resolves only inside the export that mentions it. The same name in two
        // exports stays two files.
        for (let i = 0; i < this.records.length; i++)
            for (const origin of this.records[i].origins)
                for (const name of this.records[i].attachments) {
                    const file = this.files.get(JSON.stringify([origin.sourceId, name]));
                    if (file) {
                        file.references++;
                        if (file.firstIndex === null)
                            file.firstIndex = i;
                    }
                    else
                        this.missingReferences++;
                }
        this.metrics = this.calculateMetrics();
    }
    /**
     * Descriptive counts only: messages, participants, active days, media and links, a 30-day
     * activity series ending at the last record, and a weekday by hour grid. System records
     * are excluded. Hours and weekdays are export-local wall time.
     */
    calculateMetrics() {
        const participants = new Map(), daily = new Map(), hours = Array(24).fill(0), week = Array.from({ length: 7 }, () => Array(24).fill(0));
        let messages = 0, system = 0, media = 0, links = 0;
        for (const r of this.records) {
            if (r.kind === 'system') {
                system++;
                continue;
            }
            messages++;
            const date = r.wallTime.slice(0, 10);
            participants.set(r.sender, (participants.get(r.sender) || 0) + 1);
            daily.set(date, (daily.get(date) || 0) + 1);
            invariant(participants.size <= 20000, 'PARTICIPANT_LIMIT', 'The archive exceeds 20,000 distinct participant names.');
            const d = new Date(r.sortTime), h = d.getUTCHours();
            hours[h]++;
            week[(d.getUTCDay() + 6) % 7][h]++;
            if (r.attachments.length || r.mediaOmitted)
                media++;
            if (/https?:\/\/[^\s<>]+/i.test(r.text))
                links++;
        }
        const last = this.records.at(-1)?.sortTime || 0, activity = [];
        if (this.records.length)
            for (let offset = 29; offset >= 0; offset--) {
                const date = new Date(last - offset * 86400000).toISOString().slice(0, 10);
                activity.push({ date, count: daily.get(date) || 0 });
            }
        return { records: this.records.length, messages, system, media, links, participants: [...participants].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)), participantCount: participants.size, activeDays: daily.size, hours, week, activity, first: this.records[0]?.wallTime || null, last: this.records.at(-1)?.wallTime || null, inputRecords: this.inputRecords, coalesced: this.coalesced, sources: this.sources.size, unresolved: [...this.sources.values()].reduce((n, s) => n + s.diagnosticCount, 0), nonMonotonic: [...this.sources.values()].reduce((n, s) => n + s.nonMonotonic, 0), missingReferences: this.missingReferences, files: this.files.size, merge: this.merge, policy: this.policy };
    }
    summary() {
        return { ...this.metrics, participants: this.metrics.participants.slice(0, 200), participantsShown: Math.min(200, this.metrics.participantCount), lastPreview: this.records.at(-1)?.text.slice(0, 100) || '' };
    }
    page(start = 0, count = 60) {
        start = integer(start, 0, this.records.length);
        count = integer(count, 1, LIMITS.pageRecords, 60);
        return { start, total: this.records.length, records: this.records.slice(start, start + count).map((r, i) => this.preview(r, start + i)) };
    }
    /** A record for display: text capped at 16,000 characters and at most 50 attachments, with `textLength` giving the full length. */
    preview(r, index) {
        return { id: r.id, index, wallTime: r.wallTime, sender: r.sender, kind: r.kind, text: r.text.slice(0, 16000), textLength: r.text.length, attachments: r.attachments.slice(0, 50), attachmentCount: r.attachments.length, mediaOmitted: r.mediaOmitted, originCount: r.origins.length, assets: r.attachments.slice(0, 50).map(name => {
                for (const o of r.origins) {
                    const f = this.files.get(JSON.stringify([o.sourceId, name]));
                    if (f)
                        return this.fileView(f);
                }
                return { name, missing: true, kind: mediaKind(name) };
            }) };
    }
    fileView(f) {
        const { file, ...safe } = f;
        return safe;
    }
    /** One record in full with its source locations and up to 65,536 characters of raw source text per location. */
    detail(index) {
        invariant(Number.isInteger(index) && index >= 0 && index < this.records.length, 'RECORD', 'That message is no longer available.');
        const r = this.records[index];
        return { ...this.preview(r, index), text: r.text, precision: r.precision, dateRaw: r.dateRaw, timeRaw: r.timeRaw, origins: r.origins.slice(0, 100).map(o => {
                const s = this.sources.get(o.sourceId);
                return { ...o, source: publicSource(s), raw: s.text.slice(o.startOffset, Math.min(o.endOffset, o.startOffset + 65536)), rawTruncated: o.endOffset - o.startOffset > 65536 };
            }) };
    }
    /** Pages through search results. The last result set is kept, so turning a page does not search again. */
    find({ query = '', filters = {}, offset = 0, limit = 40 } = {}) {
        const key = JSON.stringify([query, filters]);
        if (this.lastSearch?.key !== key)
            this.lastSearch = { key, indices: search(this.records, query, filters) };
        const { indices } = this.lastSearch;
        offset = integer(offset, 0, indices.length);
        limit = integer(limit, 1, 100, 40);
        return { total: indices.length, offset, records: indices.slice(offset, offset + limit).map(i => this.preview(this.records[i], i)) };
    }
    /**
     * Resolves a position by record id, by date or by index. A date finds the first record on
     * or after that day by binary search over the time-ordered records. An id that no longer
     * exists returns the last record with `found: false`.
     * @returns {{index: number, found: boolean}}
     */
    jump({ date, id, index } = {}) {
        if (id) {
            const i = this.records.findIndex(r => r.id === id);
            return { index: i < 0 ? Math.max(0, this.records.length - 1) : i, found: i >= 0 };
        }
        if (date) {
            invariant(/^\d{4}-\d{2}-\d{2}$/.test(date), 'DATE', 'Use YYYY-MM-DD.');
            let lo = 0, hi = this.records.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                if (this.records[mid].wallTime.slice(0, 10) < date)
                    lo = mid + 1;
                else
                    hi = mid;
            }
            return { index: Math.min(lo, Math.max(0, this.records.length - 1)), found: lo < this.records.length };
        }
        return { index: integer(index, 0, Math.max(0, this.records.length - 1)), found: true };
    }
    media({ kind = '', offset = 0, limit = 40 } = {}) {
        const files = [...this.files.values()].filter(f => !kind || f.kind === kind);
        offset = integer(offset, 0, files.length);
        limit = integer(limit, 1, 100, 40);
        return { total: files.length, offset, files: files.slice(offset, offset + limit).map(f => this.fileView(f)) };
    }
    /** A page of the open sources with their counts and diagnostic summaries. */
    ledger({ offset = 0, limit = 20 } = {}) {
        const sources = [...this.sources.values()];
        offset = integer(offset, 0, sources.length);
        limit = integer(limit, 1, 50, 20);
        return { total: sources.length, offset, sources: sources.slice(offset, offset + limit).map(publicSource) };
    }
    /** One diagnostic group with up to 65,536 characters of its raw source text. */
    diagnostic({ sourceId, index = 0 }) {
        const s = this.sources.get(sourceId);
        invariant(s, 'SOURCE', 'Unknown source.');
        const d = s.diagnostics[index];
        invariant(d, 'DIAGNOSTIC', 'Unknown unresolved group.');
        return { ...d, source: publicSource(s), raw: s.text.slice(d.startOffset, Math.min(d.endOffset, d.startOffset + 65536)), rawTruncated: d.endOffset - d.startOffset > 65536 };
    }
}
