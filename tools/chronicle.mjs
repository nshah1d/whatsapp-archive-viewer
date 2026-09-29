#!/usr/bin/env node
/**
 * Command-line access to the reader's own parser and engine: `catalogue`, `inspect` (counts
 * only) and `export`. Sources are only read, and an export never replaces an existing file.
 */
import { readFile, open, mkdir, lstat, readdir, realpath, unlink, rmdir, link } from 'node:fs/promises';
import { join, resolve, relative, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { parseText, decodeBytes, publicSource } from '../public/js/core/parser.js';
import { ArchiveEngine } from '../public/js/core/engine.js';
import { jsonLines, messageCSV, csvCell, FORMULA_PREFIX } from '../public/js/core/export.js';
import { LIMITS, invariant } from '../public/js/core/limits.js';
const digest = value => createHash('sha256').update(value).digest('hex');
/** Transcripts under an archive root, to a depth of eight folders and 100,000 entries. Hidden entries are ignored and links are reported. */
export async function discover(root) {
    const canonical = await realpath(root);
    invariant(!(await lstat(root)).isSymbolicLink(), 'SYMLINK', 'The archive root must be a directory, not a symbolic link.');
    const files = [], warnings = [];
    let visited = 0;
    async function walk(dir, depth) {
        for (const item of await readdir(dir, { withFileTypes: true })) {
            if (item.name.startsWith('.'))
                continue;
            invariant(++visited <= 100000, 'ENTRY_LIMIT', 'The archive exceeds 100,000 entries.');
            const path = join(dir, item.name);
            if (item.isSymbolicLink()) {
                warnings.push('A symbolic link was excluded.');
                continue;
            }
            if (item.isDirectory()) {
                if (depth === 8) {
                    warnings.push('A directory beyond depth eight was excluded.');
                    continue;
                }
                await walk(path, depth + 1);
            }
            else if (item.isFile() && /^(?:_chat|WhatsApp Chat.*)\.txt$/i.test(item.name))
                files.push(path);
        }
    }
    await walk(canonical, 0);
    return { files: files.sort(), warnings, visited };
}
/**
 * Parses the given transcripts into one conversation, with each export's attachment names and sizes.
 * @throws {ChronicleError} on links, size limits, a file changing while read, or a parse failure.
 */
export async function load(files, { dateOrder = 'auto', merge = false } = {}) {
    const parsed = [], descriptors = [];
    let bytes = 0;
    for (const file of files) {
        const path = resolve(file), info = await lstat(path);
        invariant(info.isFile() && !info.isSymbolicLink(), 'FILE', 'Select regular transcript files, not links.');
        invariant(info.size <= LIMITS.sourceBytes, 'SOURCE_LIMIT', 'A transcript exceeds 128 MiB.');
        bytes += info.size;
        invariant(bytes <= LIMITS.conversationBytes, 'CONVERSATION_LIMIT', 'The selected transcripts exceed 256 MiB.');
        const input = await readFile(path);
        invariant(input.length === info.size, 'FILE_CHANGED', 'A source changed while being read.');
        const id = digest(path), hash = digest(input), decoded = decodeBytes(input);
        const descriptor = { id, title: basename(dirname(path)), filename: basename(path), dateOrder, hash, bytes: input.length, files: [] };
        // Include only sibling file metadata. Media bytes are not read or exported.
        for (const item of await readdir(dirname(path), { withFileTypes: true })) {
            if (!item.isFile() || item.name.startsWith('.') || item.name === basename(path) || /^(?:_chat|WhatsApp Chat.*)\.txt$/i.test(item.name))
                continue;
            const assetPath = join(dirname(path), item.name), s = await lstat(assetPath);
            descriptor.files.push({ id: digest(assetPath), name: item.name, size: s.size });
            invariant(descriptor.files.length <= 20000, 'FILES_LIMIT', 'An export exceeds 20,000 sibling attachments.');
        }
        parsed.push(parseText(decoded.text, { ...descriptor, ...decoded }));
        descriptors.push(descriptor);
    }
    invariant(parsed.length > 0, 'SOURCES', 'No transcript sources were selected.');
    return new ArchiveEngine(parsed, descriptors, { merge });
}
/**
 * Writes the output to a private temporary file, then links it into place. link() fails when
 * the destination exists, so an existing file is never replaced and a partial file never
 * appears under the output name.
 */
async function writeExclusive(path, generator) {
    const temporary = join(dirname(path), '.chronicle-' + randomBytes(16).toString('hex') + '.tmp');
    const handle = await open(temporary, 'wx', 0o600);
    try {
        await pipeline(Readable.from(generator), handle.createWriteStream());
        await link(temporary, path);
    }
    finally {
        await handle.close().catch(() => {
        });
        await unlink(temporary).catch(() => {
        });
    }
}
// The table export records which cells received a formula guard, so a loader can remove
// exactly those apostrophes and no others.
const formulaGuarded = value => typeof value === 'string' && FORMULA_PREFIX.test(value) ? 1 : 0;
const row = values => values.map(csvCell).join(',') + '\r\n';
function* sourceRows(engine) {
    yield row(['source_id', 'title', 'filename', 'sha256', 'byte_count', 'encoding', 'requested_date_order', 'resolved_date_order', 'line_count', 'record_count', 'unresolved_count', 'title_guarded', 'filename_guarded']);
    for (const s of engine.sources.values())
        yield row([s.id, s.title, s.filename, s.hash, s.bytes, s.encoding, s.requestedDateOrder, s.resolvedDateOrder, s.lines, s.recordCount, s.diagnosticCount, formulaGuarded(s.title), formulaGuarded(s.filename)]);
}
function* recordRows(engine) {
    yield row(['message_id', 'wall_time', 'time_precision', 'kind', 'sender', 'message_text', 'attachment_names_json', 'media_omitted', 'sender_guarded', 'message_text_guarded']);
    for (const r of engine.records)
        yield row([r.id, r.wallTime, r.precision, r.kind, r.sender || '', r.text, JSON.stringify(r.attachments), r.mediaOmitted ? 1 : 0, formulaGuarded(r.sender || ''), formulaGuarded(r.text)]);
}
function* originRows(engine) {
    yield row(['message_id', 'source_id', 'start_line', 'end_line']);
    for (const r of engine.records)
        for (const o of r.origins)
            yield row([r.id, o.sourceId, o.startLine, o.endLine]);
}
function* unresolvedRows(engine) {
    yield row(['source_id', 'code', 'start_line', 'end_line', 'raw_text', 'raw_text_guarded']);
    for (const s of engine.sources.values())
        for (const d of s.diagnostics)
            yield row([s.id, d.code, d.startLine, d.endLine, s.text.slice(d.startOffset, d.endOffset), formulaGuarded(s.text.slice(d.startOffset, d.endOffset))]);
}
async function fileDigest(path) {
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path))
        hash.update(chunk);
    return hash.digest('hex');
}
/** Writes sources, messages, origins and unresolved groups as CSV tables with a SHA-256 manifest. A failure removes every file already written. */
async function tables(path, engine) {
    await mkdir(path, { mode: 0o700 });
    const created = [];
    try {
        for (const [name, fn] of [['sources.csv', sourceRows], ['messages.csv', recordRows], ['origins.csv', originRows], ['unresolved.csv', unresolvedRows]]) {
            await writeExclusive(join(path, name), fn(engine));
            created.push(name);
        }
        const sha256 = {};
        for (const name of created)
            sha256[name] = await fileDigest(join(path, name));
        const manifest = { sha256, schema: 'chronicle-tables/v1', timeZone: null, formulaGuard: 'A leading apostrophe protects formula-shaped text cells. Remove exactly one leading apostrophe only where the corresponding _guarded column equals 1. Other cells are unchanged.', counts: { sources: engine.sources.size, records: engine.records.length, origins: engine.records.reduce((n, r) => n + r.origins.length, 0) } };
        await writeExclusive(join(path, 'manifest.json'), [JSON.stringify(manifest, null, 2)]);
        created.push('manifest.json');
    }
    catch (e) {
        for (const name of created)
            await unlink(join(path, name)).catch(() => {
            });
        await rmdir(path).catch(() => {
        });
        throw e;
    }
}
export function argumentsFor(argv) {
    const [command, ...args] = argv, result = { command, inputs: [], dateOrder: 'auto', format: 'jsonl', merge: false, acknowledge: false };
    for (let i = 0; i < args.length; i++) {
        const flag = args[i];
        if (flag === '--merge') {
            result.merge = true;
            continue;
        }
        if (flag === '--acknowledge-content') {
            result.acknowledge = true;
            continue;
        }
        invariant(['--input', '--root', '--date-order', '--output', '--format'].includes(flag), 'ARGUMENT', `Unknown argument: ${flag}`);
        const value = args[++i];
        invariant(value && !value.startsWith('--'), 'ARGUMENT', `Missing value for ${flag}.`);
        if (flag === '--input')
            result.inputs.push(value);
        else
            result[{ '--root': 'root', '--date-order': 'dateOrder', '--output': 'output', '--format': 'format' }[flag]] = value;
    }
    return result;
}
async function main() {
    if (process.argv.length < 3 || process.argv.includes('--help')) {
        console.log('Project Chronicle 1.0.0\n\nnode tools/chronicle.mjs inspect --root /private/exports --date-order dmy\nnode tools/chronicle.mjs export --input first/_chat.txt --input later/_chat.txt --merge --date-order dmy --format jsonl --output conversation.jsonl --acknowledge-content\n\nCommands: catalogue (metadata counts), inspect (parsed counts), export.\nFormats: jsonl, csv, tables. Sources are read-only; existing outputs are never overwritten.');
        return;
    }
    const options = argumentsFor(process.argv.slice(2));
    invariant(['catalogue', 'inspect', 'export'].includes(options.command), 'COMMAND', 'Use catalogue, inspect or export.');
    const discovery = options.root ? await discover(options.root) : { files: [], warnings: [] };
    const files = [...discovery.files, ...options.inputs];
    if (options.command === 'catalogue') {
        console.log(JSON.stringify({ sources: files.length, warnings: discovery.warnings }, null, 2));
        return;
    }
    if (options.command === 'export') {
        invariant(options.acknowledge, 'ACKNOWLEDGEMENT', 'Content exports require --acknowledge-content.');
        invariant(options.output, 'OUTPUT', 'Choose a new output path.');
        invariant(['jsonl', 'csv', 'tables'].includes(options.format), 'FORMAT', 'Use jsonl, csv or tables.');
    }
    const engine = await load(files, options);
    const { participants, lastPreview, ...counts } = engine.summary();
    if (options.command === 'inspect') {
        console.log(JSON.stringify({ ...counts, warnings: discovery.warnings }, null, 2));
        return;
    }
    const output = resolve(options.output);
    if (options.format === 'tables')
        await tables(output, engine);
    else
        await writeExclusive(output, options.format === 'csv' ? messageCSV(engine) : jsonLines(engine));
    console.log(JSON.stringify({ written: true, format: options.format, records: engine.records.length, sources: engine.sources.size, warnings: discovery.warnings }));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    main().catch(error => {
        console.error(`${error.code || 'ERROR'}: ${error.message}`);
        process.exitCode = 1;
    });
