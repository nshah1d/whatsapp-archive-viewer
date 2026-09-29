import test from 'node:test';
import assert from 'node:assert/strict';
import { LocalAdapter, mediaMime, safeRelative } from '../public/js/adapters.js';
const transcript = '[13/08/2026, 09:00] A: <attached: image.png>\n';
function file(path, body) {
    const value = new File([body], path.split('/').at(-1), { lastModified: 1 });
    Object.defineProperty(value, 'webkitRelativePath', { value: path });
    return value;
}
test('local paths reject traversal, absolute paths, controls and backslashes', () => {
    for (const p of ['../x', 'a/../x', '/root', 'a\\x', 'a\0b', './x'])
        assert.equal(safeRelative(p), false);
    assert.equal(safeRelative('archive/聊天/_chat.txt'), true);
});
test('duplicate relative input paths fail instead of silently overwriting', async () => assert.rejects(new LocalAdapter().init([file('a/_chat.txt', transcript), file('a/_chat.txt', transcript)]), { code: 'DUPLICATE_PATH' }));
test('folder discovery does not confuse text attachments with transcripts', async () => {
    const a = await new LocalAdapter().init([file('a/_chat.txt', transcript), file('a/notes.txt', 'a note')]);
    assert.equal(a.sources.length, 1);
    assert.equal(a.sources[0].files.length, 1);
});
test('arbitrary text filenames require the explicit text-picker route', async () => assert.rejects(new LocalAdapter().init([file('one.txt', transcript), file('two.txt', transcript)]), { code: 'NO_TRANSCRIPTS' }));
test('format sniffing rejects script content disguised as an image', () => assert.equal(mediaMime(new TextEncoder().encode('<svg onload=alert(1)>'), 'image.jpg'), null));
test('format sniffing recognises raster signatures without trusting MIME metadata', () => assert.equal(mediaMime(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), 'x.bin'), 'image/png'));
test('local preview URLs are pooled and revoked by owner', async () => {
    const a = await new LocalAdapter().init([file('a/_chat.txt', transcript), file('a/image.png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))]);
    const s = a.sources[0], asset = { ...s.files[0], sourceId: s.id };
    const one = await a.assetURL(asset, { owner: 'modal' }), two = await a.assetURL(asset, { owner: 'modal' });
    assert.equal(one, two);
    assert.equal(a.pools.get('modal').size, 1);
    a.release('modal');
    assert.equal(a.pools.size, 0);
});
test('cancelled asynchronous preview does not allocate a late object URL', async () => {
    const a = await new LocalAdapter().init([file('a/_chat.txt', transcript), file('a/image.png', new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]))]);
    const s = a.sources[0], asset = { ...s.files[0], sourceId: s.id }, pending = a.assetURL(asset, { owner: 'modal' });
    a.release('modal');
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(a.pools.size, 0);
});
test('download-only local files receive an octet-stream blob', async () => {
    const a = await new LocalAdapter().init([file('a/_chat.txt', transcript), file('a/unsafe.html', '<script>bad()</script>')]);
    const s = a.sources[0], url = await a.assetURL({ ...s.files[0], sourceId: s.id }, { download: true });
    assert.equal((await fetch(url)).headers.get('content-type'), 'application/octet-stream');
    a.release();
});
