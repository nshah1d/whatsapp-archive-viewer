import { LIMITS, ChronicleError, invariant } from './limits.js';
// Exports can begin a line with a byte order mark or bidirectional control marks before the header.
const CONTROL_START = /^[\uFEFF\u200e\u200f\u202a-\u202e\u2066-\u2069]+/;
const DATE = '(\\d{1,4}[/.\\-]\\d{1,2}[/.\\-]\\d{1,4})';
const TIME = '(\\d{1,2}:\\d{2}(?::\\d{2})?(?:[ \\u00a0\\u202f]*[AaPp][Mm])?)';
const IOS = new RegExp('^\\[' + DATE + ',?\\s+' + TIME + '\\] ?(.*)$');
const ANDROID = new RegExp('^' + DATE + ',?\\s+' + TIME + '\\s+-\\s?(.*)$');
// A line that starts like a date but is not a full header. Before the first record it is reported
// as an unrecognised header rather than as preamble text.
const LOOKS_DATED = /^\[?\d{1,4}[/.\-]\d{1,2}[/.\-]\d{1,4}(?:[,\s\]])/;
const pad = n => String(n).padStart(2, '0');
/**
 * Decodes a transcript as UTF-8, or as UTF-16 when a byte order mark says so. Decoding is
 * fatal: invalid bytes stop the import instead of becoming replacement characters that would
 * then be treated as message text.
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {{text: string, encoding: string}}
 * @throws {ChronicleError} SOURCE_LIMIT, ENCODING or BINARY_TEXT.
 */
export function decodeBytes(input) {
    const b = input instanceof Uint8Array ? input : new Uint8Array(input);
    invariant(b.length <= LIMITS.sourceBytes, 'SOURCE_LIMIT', 'This transcript exceeds the 128 MiB source limit.');
    const encoding = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : 'utf-8';
    let text;
    try {
        text = new TextDecoder(encoding, { fatal: true }).decode(b);
    }
    catch {
        throw new ChronicleError('ENCODING', 'The transcript is not valid UTF-8 or BOM-marked UTF-16. Convert a copy without replacing invalid characters.');
    }
    invariant(!text.includes('\0'), 'BINARY_TEXT', 'The transcript contains NUL bytes. It may be a binary file or unmarked UTF-16.');
    return { text, encoding };
}
/**
 * Yields each line, ending at LF, CRLF or a lone CR, with 1-based line numbers. Offsets index
 * the decoded text, so a record's exact original lines can be sliced back out of it.
 */
export function* lines(text) {
    let start = 0, number = 1;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === '\n' || text[i] === '\r') {
            const end = i;
            if (text[i] === '\r' && text[i + 1] === '\n')
                i++;
            yield { value: text.slice(start, end), start, end: i + 1, number: number++ };
            start = i + 1;
        }
    }
    if (start < text.length)
        yield { value: text.slice(start), start, end: text.length, number };
}
/**
 * `form` is the header shape the export uses ('ios' or 'android'). Once known, a line in the
 * other shape is message text: a typed "12/10/24, 09:00 - ..." inside an iOS export must not
 * open a record.
 */
function header(line, form = null) {
    // Normalise header numerals only; the message payload is retained verbatim.
    const clean = line.replace(CONTROL_START, '');
    const normal = clean.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, c => String(c.charCodeAt(0) - (c < '\u06f0' ? 0x660 : 0x6f0)));
    const ios = form !== 'android' ? normal.match(IOS) : null;
    const match = ios || (form !== 'ios' ? normal.match(ANDROID) : null);
    if (!match)
        return { dated: LOOKS_DATED.test(normal) };
    // Header replacements are one code unit each. Slice the original payload.
    const payload = clean.slice(clean.length - match[3].length);
    return { date: match[1], time: match[2], payload, dated: true, form: ios ? 'ios' : 'android' };
}
/** The first header in an export fixes its shape; WhatsApp never mixes shapes in one file. */
function headerForm(text) {
    for (const line of lines(text)) {
        const h = header(line.value);
        if (h.date)
            return h.form;
    }
    return null;
}
function dateParts(date) {
    const m = date.match(/^(\d{1,4})([/.\-])(\d{1,2})\2(\d{1,4})$/);
    return m ? [Number(m[1]), Number(m[3]), Number(m[4]), m[1].length, m[4].length] : null;
}
/**
 * Decides whether dates in an export read day first, month first or year first. A first part
 * above 12 proves day first; a second part above 12 proves month first. Evidence for both
 * orders, or only dates such as 03/04 that read both ways, stops the import so the reader
 * chooses: guessing would place messages on the wrong day without any visible sign.
 * @param {string} text
 * @param {'auto'|'dmy'|'mdy'|'ymd'} [requested] Any value other than 'auto' is returned as given.
 * @returns {'dmy'|'mdy'|'ymd'}
 * @throws {ChronicleError} DATE_ORDER, MIXED_DATE_ORDER or AMBIGUOUS_DATE.
 */
export function resolveDateOrder(text, requested = 'auto') {
    invariant(['auto', 'dmy', 'mdy', 'ymd'].includes(requested), 'DATE_ORDER', 'Choose auto, dmy, mdy or ymd.');
    if (requested !== 'auto')
        return requested;
    let dmy = false, mdy = false, ambiguous = false, iso = false, nonISO = false;
    const form = headerForm(text);
    for (const line of lines(text)) {
        const h = header(line.value, form);
        if (!h.date)
            continue;
        const p = dateParts(h.date);
        if (!p)
            continue;
        if (p[3] === 4) {
            iso = true;
            continue;
        }
        nonISO = true;
        if (p[0] > 12 && p[0] <= 31 && p[1] >= 1 && p[1] <= 12)
            dmy = true;
        if (p[1] > 12 && p[1] <= 31 && p[0] >= 1 && p[0] <= 12)
            mdy = true;
        if (p[0] >= 1 && p[0] <= 12 && p[1] >= 1 && p[1] <= 12 && p[0] !== p[1])
            ambiguous = true;
    }
    invariant(!(dmy && mdy), 'MIXED_DATE_ORDER', 'This source contains conflicting date-order evidence. Choose the export locale and review the unresolved records.');
    if (dmy)
        return 'dmy';
    if (mdy)
        return 'mdy';
    invariant(!ambiguous, 'AMBIGUOUS_DATE', 'Dates such as 03/04 have two valid meanings. Choose day/month or month/day for this export.');
    return iso && !nonISO ? 'ymd' : 'dmy';
}
/**
 * Reads one header's date and time as export-local wall time. The export carries no time
 * zone, so `sortTime` is that wall time counted as UTC and is used only for ordering.
 * A four-digit first part is always read as the year; a two-digit year is taken as 20xx.
 * @returns {{wallTime: string, sortTime: number, precision: 'minute'|'second'}|null} null
 *   when the date or time does not exist, such as 31 February or 13:00 PM.
 */
export function parseTimestamp(date, time, order) {
    const p = dateParts(date);
    if (!p)
        return null;
    let [a, b, c] = p, year, month, day;
    if (p[3] === 4 || order === 'ymd') {
        year = a;
        month = b;
        day = c;
    }
    else {
        year = c;
        [day, month] = order === 'mdy' ? [b, a] : [a, b];
        if (p[4] === 2)
            year += 2000;
    }
    const t = time.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?(?:[ \u00a0\u202f]*([AP]M))?$/i);
    if (!t)
        return null;
    let hour = Number(t[1]);
    const minute = Number(t[2]), second = Number(t[3] || 0);
    if (t[4]) {
        if (hour < 1 || hour > 12)
            return null;
        hour = hour % 12 + (t[4].toLowerCase() === 'pm' ? 12 : 0);
    }
    if (year < 100 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59)
        return null;
    const ms = Date.UTC(year, month - 1, day, hour, minute, second), d = new Date(ms);
    if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day)
        return null;
    return { wallTime: `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}T${pad(hour)}:${pad(minute)}:${pad(second)}`, sortTime: ms, precision: t[3] === undefined ? 'minute' : 'second' };
}
/**
 * Attachment filenames named in a message, in either export form: `<attached: name>` or a
 * line ending in `(file attached)`.
 * @param {string} text
 * @returns {string[]}
 */
export function attachmentNames(text) {
    const found = new Set();
    for (const m of text.matchAll(/<attached:\s*([^<>\r\n]+)>/gi))
        found.add(m[1].trim());
    for (const line of text.split('\n')) {
        const trimmed = line.trim(), suffix = ' (file attached)';
        if (trimmed.toLowerCase().endsWith(suffix)) {
            const name = trimmed.slice(0, -suffix.length).trim();
            if (name)
                found.add(name);
        }
    }
    return [...found];
}
/**
 * Parses one decoded transcript into records. A valid header opens a record and every
 * following line that is not a valid header belongs to it. Lines before the first record
 * cannot be placed and are kept as diagnostic groups (PREAMBLE, UNRECOGNISED_HEADER or
 * INVALID_TIMESTAMP) with their line ranges, so nothing from the source is dropped without trace.
 * @param {string} text
 * @param {object} [options] Source identity and metadata; `dateOrder` defaults to 'auto'.
 * @returns {{source: object, records: object[]}}
 * @throws {ChronicleError} NO_HEADERS, a date-order decision the reader must make, or a limit.
 */
export function parseText(text, { id = 'source', title = id, filename = '_chat.txt', hash = '', dateOrder = 'auto', encoding = 'utf-8', bytes = 0 } = {}) {
    invariant(typeof text === 'string', 'INPUT', 'Transcript text must be a string.');
    invariant(typeof id === 'string' && id.length > 0 && id.length <= 512, 'SOURCE_ID', 'Source identifiers must be non-empty and at most 512 characters.');
    invariant(text.length <= LIMITS.sourceBytes, 'SOURCE_LIMIT', 'The decoded transcript is too large.');
    let resolved;
    try {
        resolved = resolveDateOrder(text, dateOrder);
    }
    catch (e) {
        e.details = { ...e.details, sourceId: id, title };
        throw e;
    }
    const records = [], diagnostics = [];
    let current = null, quarantine = null, lineCount = 0, headerCount = 0, nonMonotonic = 0, lastTime = -Infinity;
    const form = headerForm(text);
    const source = { id, title, filename, hash, bytes, encoding, requestedDateOrder: dateOrder, resolvedDateOrder: resolved, text, lines: 0, recordCount: 0, diagnosticCount: 0, diagnostics, nonMonotonic: 0 };
    function flushBad() {
        if (!quarantine)
            return;
        diagnostics.push(quarantine);
        quarantine = null;
        invariant(diagnostics.length <= LIMITS.diagnosticGroups, 'DIAGNOSTIC_LIMIT', 'This source has more than 10,000 unresolved groups. Import stopped without committing partial data.');
    }
    function flush() {
        if (!current)
            return;
        current.text = current.parts.join('\n');
        delete current.parts;
        delete current.characterCount;
        invariant(current.text.length <= LIMITS.messageCharacters, 'MESSAGE_LIMIT', 'A message exceeds 524,288 characters. Import stopped without committing partial data.', { sourceId: id, line: current.origins[0].startLine });
        current.attachments = attachmentNames(current.text);
        current.mediaOmitted = /(?:<media omitted>|\b(?:image|video|audio|sticker|document) omitted\b)/i.test(current.text);
        // Identity follows the source bytes and the starting line. Saved positions and
        // bookmarks stay valid while the file is unchanged and fall back when it changes.
        current.id = `${id}:${hash.slice(0, 16)}:${current.origins[0].startLine}`;
        current.ordinal = records.length;
        if (current.sortTime < lastTime)
            nonMonotonic++;
        lastTime = current.sortTime;
        records.push(current);
        current = null;
        invariant(records.length <= LIMITS.records, 'RECORD_LIMIT', 'This source exceeds one million records.');
    }
    for (const line of lines(text)) {
        lineCount = line.number;
        const h = header(line.value, form);
        // Inside an open record, any line that is not a valid header is message text. Treating a
        // typed date or an impossible header-shaped line as a new header would cut the message and
        // withhold the lines that follow it.
        const timestamp = h.date ? parseTimestamp(h.date, h.time, resolved) : null;
        if (current && !timestamp) {
            current.characterCount += line.value.length + 1;
            invariant(current.characterCount <= LIMITS.messageCharacters, 'MESSAGE_LIMIT', 'A multiline message exceeds 524,288 characters.', { sourceId: id, line: line.number });
            current.parts.push(line.value);
            current.origins[0].endLine = line.number;
            current.origins[0].endOffset = line.end;
            continue;
        }
        if (h.date) {
            headerCount++;
            flush();
            flushBad();
            if (!timestamp) {
                quarantine = { code: 'INVALID_TIMESTAMP', startLine: line.number, endLine: line.number, startOffset: line.start, endOffset: line.end };
                continue;
            }
            const colon = h.payload.indexOf(': '), emptySender = h.payload.endsWith(':') ? h.payload.length - 1 : -1;
            const split = colon >= 0 ? colon : emptySender;
            const sender = split > 0 ? h.payload.slice(0, split) : null;
            invariant(!sender || sender.length <= 1024, 'SENDER_LIMIT', 'A sender name exceeds 1,024 characters.', { sourceId: id, line: line.number });
            invariant(h.payload.length <= LIMITS.messageCharacters + 1026, 'MESSAGE_LIMIT', 'A message exceeds the supported character limit.', { sourceId: id, line: line.number });
            current = { characterCount: h.payload.length - (sender ? split + (colon >= 0 ? 2 : 1) : 0), ...timestamp, dateRaw: h.date, timeRaw: h.time, sender, kind: sender ? 'message' : 'system', parts: [sender ? h.payload.slice(split + (colon >= 0 ? 2 : 1)) : h.payload], origins: [{ sourceId: id, startLine: line.number, endLine: line.number, startOffset: line.start, endOffset: line.end }], attachments: [] };
        }
        else if (h.dated) {
            flushBad();
            quarantine = { code: 'UNRECOGNISED_HEADER', startLine: line.number, endLine: line.number, startOffset: line.start, endOffset: line.end };
        }
        else if (quarantine) {
            quarantine.endLine = line.number;
            quarantine.endOffset = line.end;
        }
        else if (line.value.length) {
            quarantine = { code: 'PREAMBLE', startLine: line.number, endLine: line.number, startOffset: line.start, endOffset: line.end };
        }
    }
    flush();
    flushBad();
    invariant(headerCount > 0 || !text.trim(), 'NO_HEADERS', 'No supported WhatsApp message headers were found. The file was not imported.', { sourceId: id, title });
    source.lines = lineCount;
    source.recordCount = records.length;
    source.diagnosticCount = diagnostics.length;
    source.nonMonotonic = nonMonotonic;
    return { source, records };
}
/** Source metadata for the interface and exports: without the full text, and with at most 200 diagnostic groups. */
export function publicSource(source) {
    const { text, diagnostics, ...rest } = source;
    return { ...rest, diagnostics: diagnostics.slice(0, LIMITS.diagnosticSamples) };
}
