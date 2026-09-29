import { publicSource } from './parser.js';
/** Record schema for exports; public/schema/chronicle-record.schema.json describes it. */
export const SCHEMA_VERSION = 'chronicle-archive/v1';
/**
 * Quotes one CSV field per RFC 4180 (https://www.rfc-editor.org/rfc/rfc4180). Text that a
 * spreadsheet would run as a formula (a leading =, +, - or @, or their full-width forms, after
 * any whitespace or control characters) is prefixed with an apostrophe, following OWASP's CSV
 * injection guidance (https://owasp.org/www-community/attacks/CSV_Injection). Numbers are
 * written unchanged.
 */
export const FORMULA_PREFIX = /^[\s\u0000-\u001f]*[=+@\-\uff1d\uff0b\uff0d\uff20]/u;
export function csvCell(value) {
    if (value === null || value === undefined)
        return '""';
    let text = String(value);
    if (typeof value !== 'number' && FORMULA_PREFIX.test(text))
        text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
}
export const csvRow = values => values.map(csvCell).join(',') + '\r\n';
/** One record in the export schema, with every source location and the date order each source was read with. */
export function exportRecord(r, sources) {
    return { schema: SCHEMA_VERSION, type: 'message', id: r.id, kind: r.kind, wall_time: r.wallTime, time_zone: null, precision: r.precision, sender: r.sender, text: r.text, attachments: r.attachments, media_omitted: r.mediaOmitted, origins: r.origins.map(o => {
            const s = sources.get(o.sourceId);
            return { source_id: s.id, source_sha256: s.hash, start_line: o.startLine, end_line: o.endLine, requested_date_order: s.requestedDateOrder, resolved_date_order: s.resolvedDateOrder };
        }) };
}
/**
 * The complete conversation as JSON Lines: a manifest, then each source with its unresolved
 * groups in full, then every record. Yielded line by line so large exports stream.
 */
export function* jsonLines(engine) {
    yield JSON.stringify({ schema: SCHEMA_VERSION, type: 'manifest', version: '1.0.0', merge_policy: engine.policy, merge_enabled: engine.merge, time_semantics: 'Export-local wall time. Time zone is not supplied by the text export.', metrics: engine.summary() }) + '\n';
    for (const s of engine.sources.values()) {
        yield JSON.stringify({ schema: SCHEMA_VERSION, type: 'source', ...publicSource(s) }) + '\n';
        for (const d of s.diagnostics)
            yield JSON.stringify({ schema: SCHEMA_VERSION, type: 'unresolved', source_id: s.id, source_sha256: s.hash, ...d, raw: s.text.slice(d.startOffset, d.endOffset) }) + '\n';
    }
    for (const r of engine.records)
        yield JSON.stringify(exportRecord(r, engine.sources)) + '\n';
}
/** Every record as one CSV row, with its source locations as a JSON column. */
export function* messageCSV(engine) {
    yield csvRow(['message_id', 'wall_time', 'time_zone', 'precision', 'kind', 'sender', 'text', 'origin_count', 'origins_json']);
    for (const r of engine.records) {
        const out = exportRecord(r, engine.sources);
        yield csvRow([r.id, r.wallTime, '', r.precision, r.kind, r.sender, r.text, r.origins.length, JSON.stringify(out.origins)]);
    }
}
