import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { Blob } from 'node:buffer';
import { createServer } from 'node:http';
const text = '[13/08/2026, 09:00] Alex: hello\n';
function client(base) {
    const w = new Worker(new URL('./worker-bridge.mjs', import.meta.url), { workerData: { base } }), pending = new Map();
    let seq = 0;
    w.on('message', data => {
        const p = pending.get(data.id);
        if (!p || data.progress)
            return;
        pending.delete(data.id);
        data.error ? p.reject(Object.assign(new Error(data.error.message), data.error)) : p.resolve(data.result);
    });
    return { w, request(op, args = {}) {
            const id = ++seq;
            return new Promise((resolve, reject) => {
                pending.set(id, { resolve, reject });
                w.postMessage({ id, op, args });
            });
        }, close: () => w.terminate() };
}
const source = (value = text, id = 'a', extra = {}) => ({ id, title: id, file: new Blob([value]), ...extra });
test('production worker loads real Blob bytes, hashes and pages', async (t) => {
    const c = client();
    t.after(c.close);
    const s = await c.request('load', { sources: [source()] });
    assert.equal(s.records, 1);
    assert.equal((await c.request('page')).records[0].text, 'hello');
    assert.equal((await c.request('ledger')).sources[0].hash.length, 64);
});
test('failed worker load keeps its previous committed engine', async (t) => {
    const c = client();
    t.after(c.close);
    await c.request('load', { sources: [source()] });
    await assert.rejects(c.request('load', { sources: [source(text, 'b'), source('not an export', 'c')] }), e => e.code === 'NO_HEADERS');
    assert.equal((await c.request('summary')).sources, 1);
    assert.equal((await c.request('ledger')).sources[0].id, 'a');
});
test('worker load supports more than 100 sources', async (t) => {
    const c = client();
    t.after(c.close);
    const s = await c.request('load', { sources: Array.from({ length: 120 }, (_, i) => source(`[13/08/2026, 09:00] A: ${i}`, 's' + i)), merge: true });
    assert.equal(s.sources, 120);
    assert.equal(s.records, 120);
});
test('worker reports ambiguous source identity', async (t) => {
    const c = client();
    t.after(c.close);
    await assert.rejects(c.request('load', { sources: [source('[03/04/2026, 09:00] A: ambiguous', 'source-x')] }), e => e.code === 'AMBIGUOUS_DATE' && e.details.sourceId === 'source-x');
});
test('worker refuses foreign-origin network input', async (t) => {
    const c = client('http://127.0.0.1/worker.js');
    t.after(c.close);
    await assert.rejects(c.request('load', { sources: [{ id: 'a', url: 'https://example.invalid/private' }] }), e => e.code === 'ORIGIN');
});
test('worker reads a real same-origin HTTP stream', async (t) => {
    const server = createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end(text);
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const c = client(base + '/worker.js');
    t.after(c.close);
    assert.equal((await c.request('load', { sources: [{ id: 'a', url: base + '/chat.txt' }] })).records, 1);
});
test('worker rejects HTTP error responses without committing them', async (t) => {
    const server = createServer((req, res) => {
        res.writeHead(401);
        res.end('private');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const c = client(base + '/worker.js');
    t.after(c.close);
    await assert.rejects(c.request('load', { sources: [{ id: 'a', url: base + '/chat' }] }), e => e.code === 'HTTP');
});
test('worker exports JSONL in bounded chunks and clears state', async (t) => {
    const c = client();
    t.after(c.close);
    await c.request('load', { sources: [source()] });
    await c.request('exportStart', { format: 'jsonl' });
    const part = await c.request('exportNext');
    assert.equal(part.done, true);
    assert.ok(part.text.includes('source_sha256'));
    await c.request('clear');
    await assert.rejects(c.request('summary'), e => e.code === 'NOT_READY');
});
test('malformed worker messages return a protocol error', async (t) => {
    const c = client();
    t.after(c.close);
    const next = new Promise(resolve => c.w.once('message', resolve));
    c.w.postMessage(null);
    assert.equal((await next).error.code, 'PROTOCOL');
});
test('unknown worker operations fail explicitly', async (t) => {
    const c = client();
    t.after(c.close);
    await c.request('load', { sources: [source()] });
    await assert.rejects(c.request('delete-everything'), e => e.code === 'OPERATION');
});
test('worker rejects concurrent loads rather than racing commits', async (t) => {
    const c = client();
    t.after(c.close);
    const p = c.request('load', { sources: [source(text.repeat(1000))] });
    const second = c.request('load', { sources: [source(text, 'b')] });
    await assert.rejects(second, e => e.code === 'BUSY');
    await p;
    assert.equal((await c.request('ledger')).sources[0].id, 'a');
});
