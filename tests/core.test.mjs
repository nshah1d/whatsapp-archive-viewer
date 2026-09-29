import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { decodeBytes, parseText, parseTimestamp, resolveDateOrder, lines, attachmentNames } from '../public/js/core/parser.js';
import { sha256, sha256Fallback } from '../public/js/core/hash.js';
import { reconcile } from '../public/js/core/reconcile.js';
import { ArchiveEngine } from '../public/js/core/engine.js';
import { compileQuery, search, mediaKind } from '../public/js/core/search.js';
import { csvCell, jsonLines, messageCSV } from '../public/js/core/export.js';
const text = '[13/08/2026, 09:01] Alex: hello\n[13/08/2026, 09:02] Maya: world\n';
const parse = (value = text, id = 'a', options = {}) => parseText(value, { id, hash: 'a'.repeat(64), ...options });
const error = (code, fn) => assert.throws(fn, e => e.code === code);
const fixtureRecord = (index, body = `record-${index}`) => {
    const date = new Date(Date.UTC(2026, 7, 1, 0, 0, index));
    return `[${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(2, '0')}/${date.getUTCFullYear()}, ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}:${String(date.getUTCSeconds()).padStart(2, '0')}] Alex: ${body}`;
};
for (const length of [0, 1, 3, 55, 56, 63, 64, 65, 127, 128, 1000, 100000])
    test(`SHA-256 fallback agrees with Node at ${length} bytes`, () => {
        const b = randomBytes(length);
        assert.equal(sha256Fallback(b), createHash('sha256').update(b).digest('hex'));
    });
test('native/fallback SHA-256 known vector', async () => assert.equal(await sha256(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'));
test('iOS messages retain senders and chronological fields', () => {
    const p = parse();
    assert.equal(p.records.length, 2);
    assert.equal(p.records[0].wallTime, '2026-08-13T09:01:00');
    assert.equal(p.records[0].sender, 'Alex');
});
test('Android, AM/PM and narrow spaces', () => {
    const p = parse('8/13/26, 12:00\u202fAM - Alex: first\n8/13/26, 12:05 PM - Maya: second\n');
    assert.equal(p.records[0].wallTime, '2026-08-13T00:00:00');
    assert.equal(p.records[1].wallTime, '2026-08-13T12:05:00');
});
test('Arabic-Indic header digits do not rewrite message digits', () => {
    const p = parse('\u200f[١٣/٠٨/٢٠٢٦, ٠٩:٠١] نور: العدد ١٣\n');
    assert.equal(p.records[0].text, 'العدد ١٣');
    assert.equal(p.records[0].wallTime, '2026-08-13T09:01:00');
});
test('system records remain visible', () => {
    const p = parse('[13/08/2026, 09:00] Alex created the group\n');
    assert.equal(p.records[0].kind, 'system');
});
test('multiline whitespace and exact raw line offsets survive', () => {
    const raw = '[13/08/2026, 09:00] Alex: start\r\n  indented  \r\n\r\nend\r\n';
    const p = parse(raw);
    assert.equal(p.records[0].text, 'start\n  indented  \n\nend');
    assert.equal(p.source.text.slice(p.records[0].origins[0].startOffset, p.records[0].origins[0].endOffset), raw);
    assert.equal(p.records[0].origins[0].endLine, 4);
});
test('empty sender messages remain messages', () => {
    assert.equal(parse('[13/08/2026, 09:00] Alex:\n').records[0].text, '');
});
test('ambiguous dates require a decision', () => error('AMBIGUOUS_DATE', () => parse('[03/04/26, 12:00] Alex: yes')));
test('explicit ambiguity choice is recorded', () => {
    const p = parse('[03/04/26, 12:00] Alex: yes', 'a', { dateOrder: 'mdy' });
    assert.equal(p.records[0].wallTime, '2026-03-04T12:00:00');
    assert.equal(p.source.requestedDateOrder, 'mdy');
});
test('mixed date-order evidence rejects automatic interpretation', () => error('MIXED_DATE_ORDER', () => parse('[13/08/26, 12:00] A: one\n[08/13/26, 12:01] A: two')));
test('ISO and symmetric numeric dates can coexist', () => {
    const p = parse('[2026-08-13, 12:00] A: one\n[08/08/26, 12:01] A: two');
    assert.equal(p.records.length, 2);
});
test('invalid calendar dates are quarantined instead of normalised', () => {
    const p = parse('[31/02/2026, 09:00] A: invalid\ncontinuation\n[13/08/2026, 09:00] A: valid');
    assert.equal(p.records.length, 1);
    assert.equal(p.source.diagnostics[0].endLine, 2);
    assert.equal(p.source.diagnosticCount, 1);
});
test('unrecognised timestamp headers and preambles are quarantined', () => {
    const p = parse('Intro\n[13/08/2026, 99:00] A: bad\n13/08/2026 strange header\n[13/08/2026, 09:00] A: valid');
    assert.deepEqual(p.source.diagnostics.map(d => d.code), ['PREAMBLE', 'INVALID_TIMESTAMP', 'UNRECOGNISED_HEADER']);
});
test('typed dates inside a message remain message text', () => {
    const raw = '[13/08/2026, 09:00] A: dates\n12/10/24 first visit\n19/10/24 second visit\n26/10/24\n29/08/24 12:08\n[13/08/2026, 09:05] B: noted';
    const p = parse(raw);
    assert.equal(p.records.length, 2);
    assert.equal(p.records[0].text, 'dates\n12/10/24 first visit\n19/10/24 second visit\n26/10/24\n29/08/24 12:08');
    assert.equal(p.records[0].origins[0].endLine, 5);
    assert.equal(p.source.diagnosticCount, 0);
});
test('another export shape typed inside a message does not open a record', () => {
    const p = parse('[13/08/2026, 09:00] A: forwarded\n13/08/2026, 10:00 - B: quoted line\n[13/08/2026, 09:05] B: reply');
    assert.equal(p.records.length, 2);
    assert.equal(p.records[0].text, 'forwarded\n13/08/2026, 10:00 - B: quoted line');
    const android = parse('13/08/2026, 09:00 - A: forwarded\n[13/08/2026, 10:00] B: quoted line\n13/08/2026, 09:05 - B: reply');
    assert.equal(android.records.length, 2);
    assert.equal(android.records[0].text, 'forwarded\n[13/08/2026, 10:00] B: quoted line');
});
test('an impossible header-shaped line inside a message remains message text', () => {
    const p = parse('[13/08/2026, 09:00] A: note\n[31/02/2026, 09:00] typed\n[13/08/2026, 09:05] B: reply');
    assert.equal(p.records.length, 2);
    assert.equal(p.records[0].text, 'note\n[31/02/2026, 09:00] typed');
    assert.equal(p.source.diagnosticCount, 0);
});
test('typed Android-shaped dates do not decide an iOS export date order', () => {
    const p = parse('[03/04/26, 12:00] A: one\n08/13/26, 12:00 - typed\n[13/08/26, 12:01] A: two');
    assert.equal(p.source.resolvedDateOrder, 'dmy');
    assert.equal(p.records.length, 2);
});
test('date reversals are counted before chronological sorting', () => {
    const e = new ArchiveEngine([parse('[13/08/2026, 10:00] A: late\n[13/08/2026, 09:00] A: early')]);
    assert.equal(e.summary().nonMonotonic, 1);
    assert.equal(e.page().records[0].text, 'early');
});
test('invalid encoding and NUL are rejected', () => {
    error('ENCODING', () => decodeBytes(new Uint8Array([0xff])));
    error('BINARY_TEXT', () => decodeBytes(new Uint8Array([65, 0, 66])));
});
test('UTF-16 little and big endian BOMs are decoded strictly', () => {
    const s = '[13/08/2026, 09:00] A: yes';
    const le = Buffer.concat([Buffer.from([255, 254]), Buffer.from(s, 'utf16le')]);
    assert.equal(decodeBytes(le).text, s);
    const be = Buffer.from(le);
    for (let i = 0; i < be.length; i += 2)
        [be[i], be[i + 1]] = [be[i + 1], be[i]];
    assert.equal(decodeBytes(be).text, s);
});
test('empty source is valid and arbitrary prose is rejected', () => {
    assert.equal(parse('').records.length, 0);
    error('NO_HEADERS', () => parse('plain prose'));
});
test('message size guard fails the whole import', () => error('MESSAGE_LIMIT', () => parse('[13/08/2026, 09:00] A: ' + 'x'.repeat(524289))));
test('unsafe prototype-shaped names are ordinary data', () => {
    const e = new ArchiveEngine([parse('[13/08/2026, 09:00] __proto__: hello\n[13/08/2026, 09:01] constructor: hi')]);
    assert.equal(e.summary().participantCount, 2);
    assert.equal({}.polluted, undefined);
});
test('timestamp validation rejects rollover and mixed separators', () => {
    for (const [d, t] of [['31/04/2026', '00:00'], ['29/02/2025', '00:00'], ['13/08/2026', '24:00'], ['13/08/2026', '12:60'], ['13/08/2026', '13:00 PM'], ['13/08-2026', '12:00']])
        assert.equal(parseTimestamp(d, t, 'dmy'), null);
});
test('calendar property: 1,000 generated valid timestamps round-trip', () => {
    for (let i = 0; i < 1000; i++) {
        const d = new Date(Date.UTC(2000 + i % 28, i % 12, 1 + i % 28, i % 24, i % 60, i % 60));
        const date = `${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear()}`, time = `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}:${String(d.getUTCSeconds()).padStart(2, '0')}`;
        assert.equal(parseTimestamp(date, time, 'dmy').wallTime, d.toISOString().slice(0, 19));
    }
});
test('attachment names support both declared export patterns', () => assert.deepEqual(attachmentNames('<attached: one.jpg>\ntwo.docx (file attached)\n<attached: one.jpg>'), ['one.jpg', 'two.docx']));
test('line generator supports CR, LF and CRLF without invented final lines', () => assert.deepEqual([...lines('a\rb\r\nc\n')].map(l => [l.value, l.number]), [['a', 1], ['b', 2], ['c', 3]]));
test('reconciliation preserves repeated same-source occurrences', () => {
    const line = '[13/08/2026, 09:00] A: yes\n';
    const result = reconcile([parse(line.repeat(3), 'a'), parse(line.repeat(2), 'b')], { merge: true });
    assert.equal(result.records.length, 3);
    assert.equal(result.coalesced, 2);
    assert.deepEqual(result.records.map(r => r.origins.length), [2, 2, 1]);
});
test('reconciliation preserves source count without an opt-in', () => assert.equal(reconcile([parse(text, 'a'), parse(text, 'b')]).records.length, 4));
test('duplicate source IDs fail instead of overwriting lineage', () => error('DUPLICATE_SOURCE', () => reconcile([parse(text, 'a'), parse(text, 'a')], { merge: true })));
test('reconciliation is invariant to source input order', () => {
    const a = parse(text, 'a'), b = parse(text, 'b');
    assert.deepEqual(reconcile([a, b], { merge: true }), reconcile([b, a], { merge: true }));
});
test('attachment and omitted-media rows are never coalesced by filename', () => {
    for (const value of ['<attached: a.jpg>', '<Media omitted>']) {
        const t = '[13/08/2026, 09:00] A: ' + value;
        assert.equal(reconcile([parse(t, 'a'), parse(t, 'b')], { merge: true }).records.length, 2);
    }
});
test('reconciliation property: maximum per-source occurrence multiplicity, 500 cases', () => {
    for (let i = 0; i < 500; i++) {
        const n = 1 + i % 7, m = 1 + (i * 3) % 11, t = '[13/08/2026, 09:00] A: ' + i + '\n';
        const r = reconcile([parse(t.repeat(n), 'a'), parse(t.repeat(m), 'b')], { merge: true });
        assert.equal(r.records.length, Math.max(n, m));
        assert.equal(r.records.reduce((s, r) => s + r.origins.length, 0), n + m);
    }
});
test('literal regex-shaped searches are harmless and literal', () => {
    const e = new ArchiveEngine([parse('[13/08/2026, 09:00] A: literal .* [a] $5')]);
    assert.equal(e.find({ query: '.*' }).total, 1);
    assert.equal(e.find({ query: '(.+)+' }).total, 0);
});
test('search combines exact sender, inclusive date and quoted terms', () => {
    const e = new ArchiveEngine([parse('[13/08/2026, 09:00] Alex Morgan: launch plan\n[14/08/2026, 09:00] Alex Morgan Jr: launch plan')]);
    assert.equal(e.find({ query: 'from:"Alex Morgan" "launch plan" after:2026-08-13 before:2026-08-13' }).total, 1);
});
test('search spans the full selected view, not the rendered page', () => {
    const p = parse(Array.from({ length: 350 }, (_, i) => `[13/08/2026, 09:00] A: row ${i}`).join('\n'));
    const e = new ArchiveEngine([p]);
    assert.equal(e.page(0, 60).records.length, 60);
    assert.equal(e.find({ query: '"row 349"' }).records[0].index, 349);
});
test('query guards reject oversized and unclosed quotes', () => {
    error('QUERY_LIMIT', () => compileQuery('x'.repeat(513)));
    error('QUERY_QUOTE', () => compileQuery('"bad'));
});
test('media kinds do not make SVG an inline image', () => {
    assert.equal(mediaKind('x.svg'), 'file');
    assert.equal(mediaKind('x.JPG'), 'image');
    assert.equal(mediaKind('x.opus'), 'audio');
});
test('engine page bounds stay within declared DOM budget', () => {
    const e = new ArchiveEngine([parse(Array.from({ length: 250 }, () => text).join(''))]);
    assert.equal(e.page(0, 100000).records.length, 180);
    assert.equal(e.page(-1, 10).start, 0);
});
test('empty engine metrics and date navigation are defined', () => {
    const e = new ArchiveEngine([parse('')]);
    assert.equal(e.summary().records, 0);
    assert.equal(e.summary().first, null);
    assert.equal(e.jump({ index: 0 }).index, 0);
});
test('metrics exclude system records and retain all participant counts', () => {
    const e = new ArchiveEngine([parse('[13/08/2026, 09:00] A created group\n[13/08/2026, 09:01] A: https://example.invalid\n[13/08/2026, 09:02] B: <attached: a.jpg>')]);
    assert.equal(e.summary().messages, 2);
    assert.equal(e.summary().system, 1);
    assert.equal(e.summary().links, 1);
    assert.equal(e.summary().media, 1);
    assert.equal(e.summary().missingReferences, 1);
});
test('detail links original raw text and fingerprints', () => {
    const e = new ArchiveEngine([parse(text, 'a')]);
    const d = e.detail(0);
    assert.equal(d.origins[0].source.hash, 'a'.repeat(64));
    assert.equal(d.origins[0].raw, text.split('\n')[0] + '\n');
    assert.equal('text' in d.origins[0].source, false);
});
test('CSV formula guards cover leading whitespace and control cells', () => {
    for (const v of ['=cmd', '+SUM(1)', '-1+2', '@SUM(1)', ' \t=1', '\r=cmd', '＝cmd', '＋SUM(1)', '－1+2', '＠SUM(1)', ' ＝1'])
        assert.ok(csvCell(v).startsWith('"\''));
    assert.equal(csvCell('A"B'), '"A""B"');
    assert.equal(csvCell(42), '"42"');
});
test('JSONL includes unresolved evidence, local-time semantics and interpretation', () => {
    const p = parse('preamble\n' + text), e = new ArchiveEngine([p]), rows = [...jsonLines(e)].map(x => JSON.parse(x));
    assert.equal(rows[0].schema, 'chronicle-archive/v1');
    const record = rows.find(r => r.type === 'message');
    assert.equal(record.time_zone, null);
    assert.ok(record.origins[0].source_sha256);
    assert.ok(rows.some(r => r.type === 'unresolved'));
});
test('CSV contains one row per retained record plus header', () => assert.equal([...messageCSV(new ArchiveEngine([parse()]))].length, 3));
test('joined library reconciles 750 source records to 650 entries', () => {
    const shared = Array.from({ length: 100 }, (_, index) => fixtureRecord(index, index === 42 ? 'ST-204' : `shared-${index}`));
    const first = [...shared, ...Array.from({ length: 300 }, (_, index) => fixtureRecord(100 + index))].join('\n');
    const second = [...shared, ...Array.from({ length: 250 }, (_, index) => fixtureRecord(400 + index))].join('\n');
    const parsed = [parse(first, 'first', { dateOrder: 'dmy' }), parse(second, 'second', { dateOrder: 'dmy' })];
    const e = new ArchiveEngine(parsed, [], { merge: true });
    assert.equal(e.summary().inputRecords, 750);
    assert.equal(e.summary().records, 650);
    assert.equal(e.summary().coalesced, 100);
    const matches = e.find({ query: 'ST-204' });
    assert.equal(matches.total, 1);
    assert.equal(matches.records[0].originCount, 2);
});
test('a 120-source selection has no artificial 64-source ceiling', () => {
    const parsed = Array.from({ length: 120 }, (_, i) => parse(`[13/08/2026, 09:00] A: export ${i}`, 's' + i));
    const e = new ArchiveEngine(parsed, [], { merge: true });
    assert.equal(e.summary().sources, 120);
    assert.equal(e.summary().records, 120);
});
test('whitespace-heavy attachment detection remains bounded', () => {
    const value = ' '.repeat(200000);
    const start = performance.now();
    assert.deepEqual(attachmentNames(value), []);
    assert.ok(performance.now() - start < 1000);
});
test('multiline character limits fail before unbounded line arrays grow', () => error('MESSAGE_LIMIT', () => parse('[13/08/2026, 09:00] A: x\n' + '\n'.repeat(524300))));
test('implausibly long sender names are rejected explicitly', () => error('SENDER_LIMIT', () => parse('[13/08/2026, 09:00] ' + 'A'.repeat(1025) + ': text')));
