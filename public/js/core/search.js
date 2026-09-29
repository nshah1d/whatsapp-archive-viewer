import { LIMITS, invariant } from './limits.js';
/** Canonical composition and lower case, so typed and stored text compare equal. */
export const normalise = text => String(text).normalize('NFC').toLowerCase();
/** Splits a query into words; double quotes keep a phrase together and `\"` is a literal quote. */
function lex(input) {
    const tokens = [];
    let value = '', quoted = false;
    for (let i = 0; i < input.length; i++) {
        const c = input[i];
        if (c === '\\' && input[i + 1] === '"') {
            value += '"';
            i++;
        }
        else if (c === '"')
            quoted = !quoted;
        else if (/\s/u.test(c) && !quoted) {
            if (value) {
                tokens.push(value);
                value = '';
            }
        }
        else
            value += c;
    }
    invariant(!quoted, 'QUERY_QUOTE', 'Close the quotation mark in your search.');
    if (value)
        tokens.push(value);
    return tokens;
}
function day(value) {
    invariant(/^\d{4}-\d{2}-\d{2}$/.test(value), 'QUERY_DATE', 'Use dates in YYYY-MM-DD format.');
    const ms = Date.parse(`${value}T00:00:00Z`);
    invariant(Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value, 'QUERY_DATE', 'That search date does not exist.');
    return value;
}
/**
 * Compiles a search into literal terms and filters. Operators are `from:`, `after:` and
 * `before:` (YYYY-MM-DD, inclusive), `has:` (media, image, video, audio, file or link) and
 * `type:` (message or system). Terms are matched as plain substrings, never as regular
 * expressions, so typed text cannot change how matching runs.
 * @param {string} [input]
 * @param {object} [filters] The same filters given as fields; an operator in `input` overrides its field.
 * @returns {object}
 * @throws {ChronicleError} QUERY_LIMIT, QUERY_QUOTE, QUERY_VALUE, QUERY_DATE, QUERY_TYPE or QUERY_RANGE.
 */
export function compileQuery(input = '', filters = {}) {
    invariant(typeof input === 'string' && input.length <= LIMITS.queryCharacters, 'QUERY_LIMIT', 'Search text is limited to 512 characters.');
    const query = { terms: [], sender: filters.sender ? normalise(filters.sender) : '', after: filters.after ? day(filters.after) : '', before: filters.before ? day(filters.before) : '', has: filters.has || '', kind: filters.kind || '' };
    for (const token of lex(input)) {
        const m = token.match(/^(from|after|before|has|type):(.*)$/i);
        if (!m) {
            query.terms.push(normalise(token));
            continue;
        }
        invariant(m[2].length > 0, 'QUERY_VALUE', `Give ${m[1]} a value.`);
        switch (m[1].toLowerCase()) {
            case 'from':
                query.sender = normalise(m[2]);
                break;
            case 'after':
                query.after = day(m[2]);
                break;
            case 'before':
                query.before = day(m[2]);
                break;
            case 'has':
                query.has = m[2].toLowerCase();
                break;
            case 'type':
                query.kind = m[2].toLowerCase();
                break;
        }
    }
    invariant(['', 'media', 'image', 'video', 'audio', 'file', 'link'].includes(query.has), 'QUERY_TYPE', 'Use has:media, image, video, audio, file or link.');
    invariant(['', 'message', 'system'].includes(query.kind), 'QUERY_TYPE', 'Use type:message or type:system.');
    invariant(!query.after || !query.before || query.after <= query.before, 'QUERY_RANGE', 'The start date must be on or before the end date.');
    return query;
}
/** Classifies an attachment by its extension for filtering and display; delivery checks the bytes separately. */
export function mediaKind(name) {
    const extension = String(name).split('.').pop().toLowerCase();
    if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif'].includes(extension))
        return 'image';
    if (['mp4', 'webm', 'mov', 'm4v'].includes(extension))
        return 'video';
    if (['mp3', 'wav', 'm4a', 'aac', 'ogg', 'opus'].includes(extension))
        return 'audio';
    return 'file';
}
/** A record matches when it passes every filter and contains every term in its sender or text. */
export function matches(record, q) {
    if (q.sender && normalise(record.sender || '') !== q.sender)
        return false;
    const date = record.wallTime.slice(0, 10);
    if ((q.after && date < q.after) || (q.before && date > q.before) || (q.kind && q.kind !== record.kind))
        return false;
    if (q.has === 'link' && !/https?:\/\/[^\s<>]+/i.test(record.text))
        return false;
    if (q.has === 'media' && !record.attachments.length && !record.mediaOmitted)
        return false;
    if (q.has && q.has !== 'media' && q.has !== 'link' && !record.attachments.some(n => mediaKind(n) === q.has))
        return false;
    if (!q.terms.length)
        return true;
    const hay = normalise(`${record.sender || ''}\n${record.text}`);
    return q.terms.every(term => hay.includes(term));
}
/** Indices of matching records across the whole conversation, in conversation order. */
export function search(records, query, filters = {}) {
    const compiled = compileQuery(query, filters), indices = [];
    for (let i = 0; i < records.length; i++)
        if (matches(records[i], compiled))
            indices.push(i);
    return indices;
}
