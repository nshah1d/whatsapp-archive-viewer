import { sha256 } from './core/hash.js';
import { ChronicleError, invariant, LIMITS } from './core/limits.js';
const base = new URL('../', import.meta.url);
/** URL of one private service operation, resolved against the application root. */
export const endpoint = (action, parameters = {}) => {
    const url = new URL('api.php', base);
    url.searchParams.set('action', action);
    for (const [k, v] of Object.entries(parameters))
        url.searchParams.set(k, v);
    return url.href;
};
async function json(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(60000), ...options });
    let data;
    try {
        data = await response.json();
    }
    catch {
        throw new ChronicleError('SERVER', 'The server did not return JSON. Check the PHP route and hosting configuration.');
    }
    if (!response.ok)
        throw new ChronicleError(data.code || 'HTTP', data.error || `Request failed (${response.status}).`, { status: response.status, ...data.details });
    return data;
}
/** Rejects a catalogue entry that does not have the expected fields and bounds. */
function sourceShape(s) {
    invariant(s && typeof s.id === 'string' && typeof s.title === 'string' && s.id.length <= 200 && s.title.length <= 2048 && Number.isSafeInteger(s.size) && s.size >= 0, 'CATALOGUE', 'The source catalogue has an invalid entry.');
    return s;
}
/**
 * Reads the archive through the private PHP service. Every request is same-origin with the
 * session cookie; login, logout and rescans also carry the CSRF token. Attachments are
 * addressed by opaque identifiers, never by path.
 */
export class ServerAdapter {
    constructor() {
        this.mode = 'server';
        this.csrf = '';
        this.label = 'Directory-backed library';
        this.groups = [];
    }
    async status() {
        const s = await json(endpoint('status'));
        this.csrf = s.csrf || '';
        return s;
    }
    async login(password) {
        const result = await json(endpoint('login'), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Chronicle-CSRF': this.csrf }, body: JSON.stringify({ password }) });
        this.csrf = result.csrf;
        return result;
    }
    async logout() {
        return json(endpoint('logout'), { method: 'POST', headers: { 'X-Chronicle-CSRF': this.csrf } });
    }
    async catalogue(force = false) {
        const data = await json(force ? endpoint('scan') : endpoint('catalogue'), force ? { method: 'POST', headers: { 'X-Chronicle-CSRF': this.csrf } } : {});
        invariant(Array.isArray(data.sources) && data.sources.length <= 10000, 'CATALOGUE', 'The server returned an invalid catalogue.');
        this.sources = data.sources.map(sourceShape);
        this.revision = data.revision;
        this.warnings = data.warnings || [];
        return this.sources;
    }
    /**
     * Source metadata and file inventory for one export. The transcript URL carries the
     * revision just read, so the service refuses the transcript (409) if the file changes in between.
     */
    async descriptor(id, dateOrder = 'auto', signal) {
        const data = await json(endpoint('source', { id }), signal ? { signal } : {});
        sourceShape(data);
        invariant(Array.isArray(data.files), 'CATALOGUE', 'The server returned an invalid file inventory.');
        return { ...data, dateOrder, url: endpoint('transcript', { id, revision: data.revision }), files: data.files.map(f => ({ ...f, url: endpoint('media', { source: id, file: f.id }) })) };
    }
    async assetURL(asset, { download = false } = {}) {
        const url = new URL(endpoint('media', { source: asset.sourceId, file: asset.id }));
        if (download)
            url.searchParams.set('download', '1');
        return url.href;
    }
    /** Service URLs hold no browser resources to release. */
    release() {
    }
}
/** Stable identifier for a selected file, derived from its relative path. */
async function identity(path) {
    return sha256(new TextEncoder().encode(path));
}
/** A relative path with no absolute start, backslash, control character, `.` or `..` segment. */
function safeRelative(path) {
    return typeof path === 'string' && path.length <= 2048 && !path.includes('\\') && !/[\x00-\x1f]/.test(path) && !path.startsWith('/') && !path.split('/').some(p => p === '..' || p === '.');
}
/**
 * Media type from the file's leading bytes, never from its name alone; the name only
 * separates M4A and AAC audio from MP4 video, which share the ISO base media header.
 * @param {Uint8Array} bytes At least the first 12 bytes of the file.
 * @param {string} name
 * @returns {string|null} null when the format is not previewed and the file is download-only.
 */
function mediaMime(bytes, name) {
    const ascii = (start, end) => String.fromCharCode(...bytes.slice(start, end));
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
        return 'image/jpeg';
    if (bytes[0] === 0x89 && ascii(1, 4) === 'PNG' && bytes[4] === 13 && bytes[5] === 10)
        return 'image/png';
    if (['GIF87a', 'GIF89a'].includes(ascii(0, 6)))
        return 'image/gif';
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP')
        return 'image/webp';
    if (ascii(4, 8) === 'ftyp') {
        if (/\.(m4a|aac)$/i.test(name))
            return 'audio/mp4';
        if (ascii(8, 12).includes('avi'))
            return 'image/avif';
        return 'video/mp4';
    }
    if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3)
        return 'video/webm';
    if (ascii(0, 4) === 'OggS')
        return 'audio/ogg';
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE')
        return 'audio/wav';
    if (ascii(0, 3) === 'ID3' || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0))
        return 'audio/mpeg';
    return null;
}
/**
 * Reads exports from files or a folder chosen on this device. Nothing is uploaded, and
 * access lasts only for this page session. Attachment previews are object URLs pooled by the
 * view that owns them (window, drawer, modal or download) and revoked when that view changes.
 */
export class LocalAdapter {
    constructor() {
        this.mode = 'local';
        this.label = 'Local files · session access';
        this.sources = [];
        this.groups = [];
        this.files = new Map();
        this.pools = new Map();
        this.generations = new Map();
        this.warnings = [];
    }
    /**
     * Builds the catalogue from the selected files. Transcripts are `_chat.txt` or
     * `WhatsApp Chat*.txt`; every other file in the same folder is that export's attachment
     * inventory. With `allText`, or when the selection holds one text file and no named
     * transcript, any `.txt` counts.
     * @param {FileList|File[]} list
     * @throws {ChronicleError} FILES_LIMIT, PATH, DUPLICATE_PATH or NO_TRANSCRIPTS.
     */
    async init(list, { allText = false } = {}) {
        invariant(list.length <= 100000, 'FILES_LIMIT', 'The selection exceeds 100,000 files. Use a directory-backed server library for this collection.');
        const entries = Array.from(list, file => ({ file, path: file.webkitRelativePath || file.name }));
        invariant(entries.every(e => safeRelative(e.path)), 'PATH', 'A selected file has an unsafe relative path.');
        invariant(new Set(entries.map(e => e.path)).size === entries.length, 'DUPLICATE_PATH', 'Two selected files have the same relative path. Choose their containing folders to preserve identity.');
        const text = entries.filter(e => /\.txt$/i.test(e.path));
        let transcripts = text.filter(e => /(?:^|\/)(?:_chat\.txt|WhatsApp Chat[^/]*\.txt)$/i.test(e.path));
        if (allText || (!transcripts.length && text.length === 1))
            transcripts = text;
        invariant(transcripts.length > 0, 'NO_TRANSCRIPTS', 'No _chat.txt or WhatsApp Chat*.txt exports were found. Use Open text exports to select differently named transcripts.');
        const transcriptSet = new Set(transcripts);
        const grouped = new Map();
        for (const e of entries) {
            const parent = e.path.slice(0, e.path.lastIndexOf('/') + 1);
            if (!grouped.has(parent))
                grouped.set(parent, []);
            grouped.get(parent).push(e);
        }
        for (const [parent, items] of grouped)
            grouped.set(parent, items.filter(item => !transcriptSet.has(item)));
        for (const entry of transcripts) {
            const id = await identity(entry.path), parent = entry.path.slice(0, entry.path.lastIndexOf('/') + 1), filename = entry.file.name;
            const title = parent ? parent.split('/').filter(Boolean).at(-1) : filename.replace(/\.txt$/i, '');
            const source = { id, title, filename, size: entry.file.size, modified: entry.file.lastModified / 1000, revision: `${entry.file.size}:${entry.file.lastModified}`, file: entry.file, files: [] };
            for (const other of grouped.get(parent) || [])
                if (other !== entry && !transcriptSet.has(other)) {
                    invariant(this.files.size < 100000, 'FILES_LIMIT', 'The selected library exceeds 100,000 source-to-attachment inventory entries.');
                    const fid = await identity(other.path);
                    source.files.push({ id: fid, name: other.file.name, size: other.file.size });
                    this.files.set(JSON.stringify([id, fid]), other.file);
                }
            this.sources.push(source);
        }
        this.sources.sort((a, b) => b.modified - a.modified || a.title.localeCompare(b.title));
        this.warnings.push('Local mode reads selected files for this session. Reopen the folder after a browser restart. A server library reconnects automatically.');
        return this;
    }
    async catalogue() {
        return this.sources;
    }
    async descriptor(id, dateOrder = 'auto') {
        const s = this.sources.find(s => s.id === id);
        invariant(s, 'SOURCE', 'The selected local file is no longer available.');
        return { ...s, dateOrder };
    }
    /**
     * An object URL for an attachment. The generation check drops a preview whose owner was
     * released while its bytes were being read, so a closed view never receives a new URL.
     */
    async assetURL(asset, { download = false, owner = 'window' } = {}) {
        const generation = this.generations.get(owner) || 0;
        const key = JSON.stringify([asset.sourceId, asset.id]), file = this.files.get(key);
        invariant(file, 'MEDIA', 'This attachment was not included in the selected folder.');
        const mime = download ? 'application/octet-stream' : mediaMime(new Uint8Array(await file.slice(0, 64).arrayBuffer()), file.name);
        invariant(mime, 'PREVIEW', 'This format is download-only.');
        if (generation !== (this.generations.get(owner) || 0))
            throw new DOMException('Preview cancelled.', 'AbortError');
        let pool = this.pools.get(owner);
        if (!pool) {
            pool = new Map();
            this.pools.set(owner, pool);
        }
        const cacheKey = key + (download ? ':download' : '');
        if (pool.has(cacheKey))
            return pool.get(cacheKey);
        invariant(pool.size < 200, 'PREVIEW_LIMIT', 'Close some media previews before opening more.');
        const url = URL.createObjectURL(new Blob([file], { type: mime }));
        pool.set(cacheKey, url);
        return url;
    }
    /** Revokes the URLs of one owner, or of every owner when none is named. */
    release(owner) {
        for (const name of owner ? [owner] : new Set([...this.pools.keys(), 'window', 'drawer', 'modal', 'download']))
            this.generations.set(name, (this.generations.get(name) || 0) + 1);
        for (const [name, pool] of this.pools) {
            if (owner && name !== owner)
                continue;
            for (const url of pool.values())
                URL.revokeObjectURL(url);
            this.pools.delete(name);
        }
    }
}
export { mediaMime, safeRelative };
