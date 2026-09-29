import { decodeBytes, parseText } from './core/parser.js';
import { sha256 } from './core/hash.js';
import { ArchiveEngine } from './core/engine.js';
import { LIMITS, invariant, ChronicleError } from './core/limits.js';
import { jsonLines, messageCSV } from './core/export.js';
/**
 * Module worker that owns the open conversation. Parsing, search, paging and export run here,
 * off the interface thread. Requests arrive as `{id, op, args}` and every reply echoes `id`.
 */
let engine = null, exportIterator = null, loading = false;
/**
 * Reads a transcript from a selected file or a same-origin URL. The body is streamed and
 * counted, so an oversized or mislabelled response stops at the limit instead of being held
 * in memory first.
 */
async function readInput(source) {
    if (source.file) {
        invariant(source.file.size <= LIMITS.sourceBytes, 'SOURCE_LIMIT', 'This transcript exceeds 128 MiB.');
        return source.file.arrayBuffer();
    }
    const url = new URL(source.url, self.location.href);
    invariant(url.origin === self.location.origin, 'ORIGIN', 'Transcript requests must stay on this origin.');
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(60000) });
    if (!response.ok)
        throw new ChronicleError('HTTP', `Transcript request failed (${response.status}). Refresh the library or sign in again.`, { status: response.status });
    const length = Number(response.headers.get('content-length'));
    invariant(!length || length <= LIMITS.sourceBytes, 'SOURCE_LIMIT', 'This transcript exceeds 128 MiB.');
    const reader = response.body.getReader(), chunks = [];
    let total = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done)
                break;
            total += value.length;
            invariant(total <= LIMITS.sourceBytes, 'SOURCE_LIMIT', 'This transcript exceeds 128 MiB.');
            chunks.push(value);
        }
    }
    catch (e) {
        await reader.cancel();
        throw e;
    }
    finally {
        reader.releaseLock();
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    return bytes.buffer;
}
self.onmessage = async ({ data }) => {
    if (!data || !Number.isSafeInteger(data.id) || typeof data.op !== 'string') {
        self.postMessage({ id: data?.id ?? null, error: { code: 'PROTOCOL', message: 'Invalid worker request.', details: {} } });
        return;
    }
    const { id, op, args = {} } = data;
    try {
        let result;
        invariant(!loading, 'BUSY', 'A source import is already in progress.');
        if (op === 'load') {
            invariant(Array.isArray(args.sources) && args.sources.length > 0, 'SOURCES', 'Select at least one source.');
            loading = true;
            try {
                const parsed = [];
                let total = 0, records = 0;
                for (let index = 0; index < args.sources.length; index++) {
                    const source = args.sources[index];
                    const buffer = await readInput(source);
                    total += buffer.byteLength;
                    invariant(total <= LIMITS.conversationBytes, 'CONVERSATION_LIMIT', 'The selected exports exceed the 256 MiB conversation limit. Read the sources separately.');
                    const hash = await sha256(buffer), decoded = decodeBytes(buffer);
                    const p = parseText(decoded.text, { ...source, ...decoded, hash, bytes: buffer.byteLength });
                    parsed.push(p);
                    records += p.records.length;
                    invariant(records <= LIMITS.records, 'RECORD_LIMIT', 'The selected exports exceed one million source records.');
                    self.postMessage({ id, progress: { completed: index + 1, total: args.sources.length, records } });
                }
                // The previous conversation stays open until every source has parsed, so a
                // failed selection leaves the reader where it was.
                const nextEngine = new ArchiveEngine(parsed, args.sources, { merge: args.merge === true });
                engine = nextEngine;
                exportIterator = null;
                result = engine.summary();
            }
            finally {
                loading = false;
            }
        }
        else if (op === 'clear') {
            engine = null;
            exportIterator = null;
            result = true;
        }
        else {
            invariant(engine, 'NOT_READY', 'Open a conversation first.');
            switch (op) {
                case 'page':
                    result = engine.page(args.start, args.count);
                    break;
                case 'summary':
                    result = engine.summary();
                    break;
                case 'detail':
                    result = engine.detail(args.index);
                    break;
                case 'search':
                    result = engine.find(args);
                    break;
                case 'jump':
                    result = engine.jump(args);
                    break;
                case 'media':
                    result = engine.media(args);
                    break;
                case 'ledger':
                    result = engine.ledger(args);
                    break;
                case 'diagnostic':
                    result = engine.diagnostic(args);
                    break;
                case 'exportStart':
                    invariant(['csv', 'jsonl'].includes(args.format), 'FORMAT', 'Choose csv or jsonl.');
                    exportIterator = (args.format === 'csv' ? messageCSV : jsonLines)(engine);
                    result = true;
                    break;
                // An export leaves the worker in chunks of about 256 Ki characters, so a large
                // export never needs one message the size of the whole file.
                case 'exportNext': {
                    invariant(exportIterator, 'EXPORT', 'Start an export first.');
                    const parts = [];
                    let chars = 0, done = false;
                    while (chars < 262144) {
                        const next = exportIterator.next();
                        if (next.done) {
                            done = true;
                            exportIterator = null;
                            break;
                        }
                        invariant(next.value.length <= 16777216, 'EXPORT_LINE_LIMIT', 'A single export row exceeds the 16 Mi-character browser transfer limit. Use the shared-core CLI.');
                        parts.push(next.value);
                        chars += next.value.length;
                    }
                    result = { text: parts.join(''), done };
                    break;
                }
                default: throw new ChronicleError('OPERATION', 'Unknown worker operation.');
            }
        }
        self.postMessage({ id, result });
    }
    catch (error) {
        self.postMessage({ id, error: { code: error.code || 'INTERNAL', message: error.message || 'Processing failed.', details: error.details || {} } });
    }
};
