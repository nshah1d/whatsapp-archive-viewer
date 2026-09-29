import strictAssert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { chmod, cp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { resolve } from 'node:path';

// Every assertion that returns is counted, so the reported total is the number actually executed.
let passed = 0;
const assert = new Proxy(strictAssert, {
    get(target, key) {
        const value = target[key];
        if (typeof value !== 'function')
            return value;
        return (...args) => {
            const result = value.apply(target, args);
            if (result && typeof result.then === 'function')
                return result.then(outcome => { passed++; return outcome; });
            passed++;
            return result;
        };
    }
});
const toolsRoot = process.env.CHRONICLE_BROWSER_TOOLS;
const require = createRequire(import.meta.url);
const playwright = toolsRoot
    ? require(resolve(toolsRoot, 'node_modules/playwright'))
    : require('playwright');
const executablePath = process.env.CHRONICLE_CHROMIUM || undefined;
const root = resolve(import.meta.dirname, '..');
const gateRoot = resolve(root, '.test-build/php-gate');
const archiveRoot = gateRoot;
const stateRoot = resolve(gateRoot, 'var');
const addedSource = resolve(archiveRoot, 'Fictional export 120');
const outsideLink = resolve(archiveRoot, 'outside-link');
const unreadableSource = resolve(archiveRoot, 'Fictional export 119/_chat.txt');
const videoFixture = 'AAAAIGZ0eXBpc29tAAACAGlzb21pc28yYXZjMW1wNDEAAAN1bW9vdgAAAGxtdmhkAAAAAAAAAAAAAAAAAAAD6AAAAMgAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAp90cmFrAAAAXHRraGQAAAADAAAAAAAAAAAAAAABAAAAAAAAAMgAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAACAAAAAgAAAAAAAkZWR0cwAAABxlbHN0AAAAAAAAAAEAAADIAAAEAAABAAAAAAIXbWRpYQAAACBtZGhkAAAAAAAAAAAAAAAAAAAyAAAACgBVxAAAAAAALWhkbHIAAAAAAAAAAHZpZGUAAAAAAAAAAAAAAABWaWRlb0hhbmRsZXIAAAABwm1pbmYAAAAUdm1oZAAAAAEAAAAAAAAAAAAAACRkaW5mAAAAHGRyZWYAAAAAAAAAAQAAAAx1cmwgAAAAAQAAAYJzdGJsAAAAvnN0c2QAAAAAAAAAAQAAAK5hdmMxAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAAAACAAIABIAAAASAAAAAAAAAABFUxhdmM2MC4zMS4xMDIgbGlieDI2NAAAAAAAAAAAAAAAGP//AAAANGF2Y0MBZAAK/+EAF2dkAAqs2UlsBEAAAAMAQAAADIPEiWWAAQAGaOvjyyLA/fj4AAAAABBwYXNwAAAAAQAAAAEAAAAUYnRydAAAAAAAAHcQAAB3EAAAABhzdHRzAAAAAAAAAAEAAAAFAAACAAAAABRzdHNzAAAAAAAAAAEAAAABAAAAOGN0dHMAAAAAAAAABQAAAAEAAAQAAAAAAQAACgAAAAABAAAEAAAAAAEAAAAAAAAAAQAAAgAAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAUAAAABAAAAKHN0c3oAAAAAAAAAAAAAAAUAAALKAAAADAAAAAwAAAAMAAAADAAAABRzdGNvAAAAAAAAAAEAAAOlAAAAYnVkdGEAAABabWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAbWRpcmFwcGwAAAAAAAAAAAAAAAAtaWxzdAAAACWpdG9vAAAAHWRhdGEAAAABAAAAAExhdmY2MC4xNi4xMDAAAAAIZnJlZQAAAwJtZGF0AAACrgYF//+q3EXpvebZSLeWLNgg2SPu73gyNjQgLSBjb3JlIDE2NCByMzEwOCAzMWUxOWY5IC0gSC4yNjQvTVBFRy00IEFWQyBjb2RlYyAtIENvcHlsZWZ0IDIwMDMtMjAyMyAtIGh0dHA6Ly93d3cudmlkZW9sYW4ub3JnL3gyNjQuaHRtbCAtIG9wdGlvbnM6IGNhYmFjPTEgcmVmPTMgZGVibG9jaz0xOjA6MCBhbmFseXNlPTB4MzoweDExMyBtZT1oZXggc3VibWU9NyBwc3k9MSBwc3lfcmQ9MS4wMDowLjAwIG1peGVkX3JlZj0xIG1lX3JhbmdlPTE2IGNocm9tYV9tZT0xIHRyZWxsaXM9MSA4eDhkY3Q9MSBjcW09MCBkZWFkem9uZT0yMSwxMSBmYXN0X3Bza2lwPTEgY2hyb21hX3FwX29mZnNldD0tMiB0aHJlYWRzPTEgbG9va2FoZWFkX3RocmVhZHM9MSBzbGljZWRfdGhyZWFkcz0wIG5yPTAgZGVjaW1hdGU9MSBpbnRlcmxhY2VkPTAgYmx1cmF5X2NvbXBhdD0wIGNvbnN0cmFpbmVkX2ludHJhPTAgYmZyYW1lcz0zIGJfcHlyYW1pZD0yIGJfYWRhcHQ9MSBiX2JpYXM9MCBkaXJlY3Q9MSB3ZWlnaHRiPTEgb3Blbl9nb3A9MCB3ZWlnaHRwPTIga2V5aW50PTI1MCBrZXlpbnRfbWluPTI1IHNjZW5lY3V0PTQwIGludHJhX3JlZnJlc2g9MCByY19sb29rYWhlYWQ9NDAgcmM9Y3JmIG1idHJlZT0xIGNyZj0yMy4wIHFjb21wPTAuNjAgcXBtaW49MCBxcG1heD02OSBxcHN0ZXA9NCBpcF9yYXRpbz0xLjQwIGFxPTE6MS4wMACAAAAAFGWIhAAz//727L4FNhTIUJZ5xxfBAAAACEGaJGxCv/5WAAAACEGeQniF/1XBAAAACAGeYXRCv1rAAAAACAGeY2pCv1rB';
const pngFixture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nWQAAAAASUVORK5CYII=', 'base64');
const appKey = randomBytes(32).toString('hex');
function wavFixture() {
    const samples = 800, dataBytes = samples * 2, buffer = Buffer.alloc(44 + dataBytes);
    buffer.write('RIFF', 0); buffer.writeUInt32LE(36 + dataBytes, 4); buffer.write('WAVE', 8);
    buffer.write('fmt ', 12); buffer.writeUInt32LE(16, 16); buffer.writeUInt16LE(1, 20); buffer.writeUInt16LE(1, 22);
    buffer.writeUInt32LE(8000, 24); buffer.writeUInt32LE(16000, 28); buffer.writeUInt16LE(2, 32); buffer.writeUInt16LE(16, 34);
    buffer.write('data', 36); buffer.writeUInt32LE(dataBytes, 40);
    return buffer;
}

await rm(gateRoot, { recursive: true, force: true });
await mkdir(gateRoot, { recursive: true, mode: 0o700 });
await cp(resolve(root, 'public'), resolve(gateRoot, 'public'), { recursive: true });
await cp(resolve(root, 'server'), resolve(gateRoot, 'server'), { recursive: true });
await mkdir(stateRoot, { mode: 0o700 });
await writeFile(resolve(gateRoot, 'public/_chat.txt'), '[13/08/2026, 09:00] Public Fixture: must stay excluded\n', { mode: 0o600 });
await writeFile(resolve(stateRoot, '_chat.txt'), '[13/08/2026, 09:00] State Fixture: must stay excluded\n', { mode: 0o600 });
for (let index = 0; index < 120; index++) {
    const folder = resolve(archiveRoot, `Fictional export ${String(index).padStart(3, '0')}`);
    await mkdir(folder, { mode: 0o700 });
    await writeFile(resolve(folder, '_chat.txt'), `[13/08/2026, 09:00] Test Person: archive-${String(index).padStart(3, '0')}\n[13/08/2026, 09:01] Test Person: <attached: note.txt>\n`, { mode: 0o600 });
    await writeFile(resolve(folder, 'note.txt'), 'Fictional host acceptance attachment.\n', { mode: 0o600 });
}
const mediaSource = resolve(archiveRoot, 'Fictional export 000');
await writeFile(resolve(mediaSource, '_chat.txt'), '[13/08/2026, 09:00] Test Person: archive-000\n[13/08/2026, 09:01] Test Person: <attached: note.txt>\n[13/08/2026, 09:02] Test Person: <attached: picture.png>\n[13/08/2026, 09:03] Test Person: <attached: tone.wav>\n[13/08/2026, 09:04] Test Person: <attached: clip.mp4>\n[13/08/2026, 09:05] Test Person: <attached: unsafe.html>\n[13/08/2026, 09:06] Test Person: <attached: missing.jpg>\n', { mode: 0o600 });
await writeFile(resolve(mediaSource, 'picture.png'), pngFixture, { mode: 0o600 });
await writeFile(resolve(mediaSource, 'tone.wav'), wavFixture(), { mode: 0o600 });
await writeFile(resolve(mediaSource, 'clip.mp4'), Buffer.from(videoFixture, 'base64'), { mode: 0o600 });
await writeFile(resolve(mediaSource, 'unsafe.html'), '<!doctype html>\n<script>globalThis.fixtureExecuted = true</script>\n', { mode: 0o600 });
await writeFile(resolve(gateRoot, 'server/config.php'), `<?php\ndeclare(strict_types=1);\nreturn [\n    'archive_root' => '${archiveRoot}',\n    'state_root' => '${stateRoot}',\n    'auth_mode' => 'password',\n    'password_hash' => '$2y$12$Gjler.vxoQkSUce93jSLJOSfzeOUPelDekDsfKbqDYaTZwseRZgd.',\n    'app_key' => '${appKey}',\n    'secure_cookie' => false,\n];\n`, { mode: 0o600 });

const probe = net.createServer();
probe.listen(0, '127.0.0.1');
await once(probe, 'listening');
const port = probe.address().port;
probe.close();
await once(probe, 'close');

const php = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', 'public'], {
    cwd: gateRoot,
    stdio: ['ignore', 'pipe', 'pipe'],
});
const logs = [];
php.stdout.on('data', chunk => logs.push(chunk.toString()));
php.stderr.on('data', chunk => logs.push(chunk.toString()));
const origin = `http://127.0.0.1:${port}`;

for (let attempt = 0; attempt < 50; attempt++) {
    try {
        const response = await fetch(`${origin}/api.php?action=status`);
        if (response.ok)
            break;
    }
    catch {
    }
    await new Promise(resolveWait => setTimeout(resolveWait, 50));
}

const browser = await playwright.chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
let siteServer = null;
try {
    const privateConfigProbe = await fetch(`${origin}/server/config.php`);
    const privateConfigBody = await privateConfigProbe.text();
    assert.equal(privateConfigBody.includes('password_hash'), false);
    assert.equal(privateConfigBody.includes(appKey), false);
    const archiveProbe = await fetch(`${origin}/archives/test-library/Fictional%20export%20000/_chat.txt`);
    assert.equal((await archiveProbe.text()).includes('archive-000'), false);
    assert.equal((await fetch(`${origin}/api.php?action=catalogue`)).status, 401);
    assert.equal((await fetch(`${origin}/api.php?action=login`, { method: 'POST', body: '{}' })).status, 403);

    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(origin);
    await page.waitForSelector('#modal[open] input[type=password]');
    await page.locator('#modal input[type=password]').fill('wrong-password');
    await page.getByRole('button', { name: 'Open private library', exact: true }).click();
    await page.waitForFunction(() => document.querySelector('#modal')?.textContent.includes('incorrect'));
    assert.ok(await page.locator('#modal').isVisible());
    await page.locator('#modal input[type=password]').fill('chronicle-test-only');
    await page.getByRole('button', { name: 'Open private library', exact: true }).click();
    await page.waitForFunction(() => document.getElementById('libraryCount')?.textContent.includes('120 exports'));
    assert.match(await page.locator('#connectionLabel').innerText(), /Directory-backed library/);

    await mkdir(addedSource, { mode: 0o700 });
    await writeFile(resolve(addedSource, '_chat.txt'), '[13/08/2026, 09:00] Test Person: archive-120\n', { mode: 0o600 });
    await page.locator('#refreshLibrary').click();
    await page.waitForFunction(() => document.getElementById('libraryCount')?.textContent.includes('121 exports'));
    assert.equal(await page.locator('.chat-item').filter({ hasText: 'Fictional export 120' }).count(), 1);
    await rm(addedSource, { recursive: true });
    await page.locator('#refreshLibrary').click();
    await page.waitForFunction(() => document.getElementById('libraryCount')?.textContent.includes('120 exports'));

    const target = page.locator('.chat-item').filter({ hasText: 'Fictional export 000' });
    await target.click();
    await page.waitForFunction(() => document.getElementById('chatTitle')?.textContent === 'Fictional export 000');
    await page.waitForSelector('#messageList article');
    assert.match(await page.locator('#chatSubtitle').innerText(), /7 messages/);
    assert.match(await page.locator('#messageList').innerText(), /archive-000/);
    assert.match(await page.locator('#messageList').innerText(), /Attachment absent from this export: missing.jpg/);

    await page.locator('#showMedia').click();
    await page.waitForSelector('.media-card');
    assert.equal(await page.locator('.media-card').count(), 5);
    await page.getByRole('button', { name: 'Photos', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.media-card').length === 1);
    assert.equal(await page.locator('.media-card').count(), 1);
    await page.locator('.media-card').click();
    await page.waitForSelector('#modal img');
    assert.ok(await page.locator('#modal img').isVisible());
    await page.keyboard.press('Escape');
    await page.locator('#closeDrawer').click();

    await page.locator('#showMedia').click();
    await page.getByRole('button', { name: 'Videos', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.media-card').length === 1);
    assert.equal(await page.locator('.media-card').count(), 1);
    await page.waitForFunction(() => document.querySelector('.media-card .video-thumb video')?.getAttribute('src'));
    assert.match(await page.locator('.media-card .video-thumb video').getAttribute('src'), /api\.php\?action=media&source=[a-f0-9]{64}&file=[a-f0-9]{64}#t=0\.1$/);
    assert.match(await page.locator('.media-card').innerText(), /1 message$/);
    await page.locator('.media-card').click();
    await page.waitForSelector('#modal video');
    assert.ok(await page.locator('#modal video').isVisible());
    await page.keyboard.press('Escape');
    await page.locator('#closeDrawer').click();

    await page.locator('#showMedia').click();
    await page.getByRole('button', { name: 'Audio', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.media-card').length === 1);
    assert.equal(await page.locator('.media-card').count(), 1);
    await page.locator('.media-card').click();
    await page.waitForSelector('#modal audio');
    assert.ok(await page.locator('#modal audio').isVisible());
    await page.keyboard.press('Escape');
    await page.locator('#closeDrawer').click();

    await page.locator('#showMedia').click();
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('.media-card').length === 2);
    assert.equal(await page.locator('.media-card').count(), 2);
    await page.locator('.media-card').filter({ hasText: 'unsafe.html' }).click();
    assert.match(await page.locator('#modal').innerText(), /download-only/);
    assert.equal(await page.locator('#modal iframe, #modal object, #modal embed').count(), 0);
    await page.keyboard.press('Escape');
    await page.locator('#closeDrawer').click();
    assert.deepEqual(errors, []);

    const routes = await page.evaluate(async () => {
        const status = await fetch('api.php?action=status').then(response => response.json());
        const catalogue = await fetch('api.php?action=catalogue').then(response => response.json());
        const source = catalogue.sources.find(item => item.title === 'Fictional export 000');
        const descriptor = await fetch(`api.php?action=source&id=${source.id}`).then(response => response.json());
        const transcript = await fetch(`api.php?action=transcript&id=${source.id}&revision=${descriptor.revision}`);
        const transcriptText = await transcript.text();
        const staleTranscript = await fetch(`api.php?action=transcript&id=${source.id}&revision=${'0'.repeat(64)}`);
        const invalidSource = await fetch('api.php?action=source&id=invalid');
        const file = descriptor.files.find(item => item.name === 'clip.mp4');
        const range = await fetch(`api.php?action=media&source=${source.id}&file=${file.id}`, { headers: { Range: 'bytes=0-9' } });
        const rangeText = await range.text();
        const fetchFile = async name => {
            const item = descriptor.files.find(entry => entry.name === name);
            const response = await fetch(`api.php?action=media&source=${source.id}&file=${item.id}`);
            return {
                status: response.status,
                type: response.headers.get('content-type'),
                disposition: response.headers.get('content-disposition'),
                nosniff: response.headers.get('x-content-type-options'),
                bytes: (await response.arrayBuffer()).byteLength,
            };
        };
        const picture = await fetchFile('picture.png');
        const tone = await fetchFile('tone.wav');
        const video = await fetchFile('clip.mp4');
        const unsafe = await fetchFile('unsafe.html');
        const rejectedScan = await fetch('api.php?action=scan', { method: 'POST' });
        const acceptedScan = await fetch('api.php?action=scan', { method: 'POST', headers: { 'X-Chronicle-CSRF': status.csrf } });
        return {
            catalogueCount: catalogue.sources.length,
            transcriptStatus: transcript.status,
            transcriptText,
            staleTranscript: staleTranscript.status,
            invalidSource: invalidSource.status,
            rangeStatus: range.status,
            rangeText,
            contentRange: range.headers.get('content-range'),
            picture,
            tone,
            video,
            unsafe,
            rejectedScan: rejectedScan.status,
            acceptedScan: acceptedScan.status,
        };
    });

    assert.equal(routes.catalogueCount, 120);
    assert.equal(routes.transcriptStatus, 200);
    assert.match(routes.transcriptText, /archive-/);
    assert.equal(routes.staleTranscript, 409);
    assert.equal(routes.invalidSource, 400);
    assert.equal(routes.rangeStatus, 206);
    assert.equal(routes.rangeText.length, 10);
    assert.match(routes.contentRange, /^bytes 0-9\//);
    assert.match(routes.picture.type, /^image\/png/);
    assert.match(routes.picture.disposition, /^inline/);
    assert.match(routes.tone.type, /^audio\/(?:x-)?wav/);
    assert.match(routes.tone.disposition, /^inline/);
    assert.match(routes.video.type, /^video\/mp4/);
    assert.match(routes.video.disposition, /^inline/);
    assert.match(routes.unsafe.type, /^application\/octet-stream/);
    assert.match(routes.unsafe.disposition, /^attachment/);
    assert.equal(routes.unsafe.nosniff, 'nosniff');
    assert.ok(routes.picture.bytes > 0 && routes.tone.bytes > 0 && routes.video.bytes > 0 && routes.unsafe.bytes > 0);
    assert.equal(routes.rejectedScan, 403);
    assert.equal(routes.acceptedScan, 200);

    const cleanScan = await page.evaluate(async () => {
        const status = await fetch('api.php?action=status').then(response => response.json());
        const response = await fetch('api.php?action=scan', { method: 'POST', headers: { 'X-Chronicle-CSRF': status.csrf } });
        const body = await response.json();
        return { status: response.status, warnings: body.warnings };
    });
    assert.equal(cleanScan.status, 200);
    assert.deepEqual(cleanScan.warnings, []);
    await symlink('/etc', outsideLink);
    const excludedLink = await page.evaluate(async () => {
        const status = await fetch('api.php?action=status').then(response => response.json());
        const response = await fetch('api.php?action=scan', { method: 'POST', headers: { 'X-Chronicle-CSRF': status.csrf } });
        const body = await response.json();
        return { status: response.status, sources: body.sources.length, warnings: body.warnings.join(' ') };
    });
    assert.equal(excludedLink.status, 200);
    assert.equal(excludedLink.sources, 120);
    assert.equal(excludedLink.warnings, '1 item was skipped in the archive folder: symbolic links, names that cannot be opened safely, or folders nested more than 8 levels deep.');
    await rm(outsideLink);

    await chmod(unreadableSource, 0o000);
    const retainedCatalogue = await page.evaluate(async () => {
        const status = await fetch('api.php?action=status').then(response => response.json());
        const failed = await fetch('api.php?action=scan', { method: 'POST', headers: { 'X-Chronicle-CSRF': status.csrf } });
        const failedBody = await failed.json();
        const current = await fetch('api.php?action=catalogue');
        const currentBody = await current.json();
        return { failedStatus: failed.status, failedCode: failedBody.code, currentStatus: current.status, sources: currentBody.sources?.length };
    });
    assert.deepEqual(retainedCatalogue, { failedStatus: 503, failedCode: 'SCAN_READ', currentStatus: 200, sources: 120 });
    await chmod(unreadableSource, 0o600);

    const cookies = await context.cookies();
    const session = cookies.find(cookie => cookie.name.startsWith('chronicle_'));
    assert.ok(session);
    assert.equal(session.httpOnly, true);
    assert.equal(session.sameSite, 'Strict');

    const logout = await page.evaluate(async () => {
        const status = await fetch('api.php?action=status').then(response => response.json());
        const response = await fetch('api.php?action=logout', { method: 'POST', headers: { 'X-Chronicle-CSRF': status.csrf } });
        const body = await response.json();
        const catalogue = await fetch('api.php?action=catalogue');
        return { logoutStatus: response.status, authenticated: body.authenticated, catalogueStatus: catalogue.status };
    });
    assert.deepEqual(logout, { logoutStatus: 200, authenticated: false, catalogueStatus: 401 });

    // A site root that is also the archive serves the entry page through deploy/site-root-index.php.
    await cp(resolve(root, 'deploy/site-root-index.php'), resolve(gateRoot, 'index.php'));
    const siteProbe = net.createServer();
    siteProbe.listen(0, '127.0.0.1');
    await once(siteProbe, 'listening');
    const sitePort = siteProbe.address().port;
    siteProbe.close();
    await once(siteProbe, 'close');
    siteServer = spawn('php', ['-S', `127.0.0.1:${sitePort}`, '-t', '.'], { cwd: gateRoot, stdio: 'ignore' });
    const siteOrigin = `http://127.0.0.1:${sitePort}`;
    let entry = null;
    for (let attempt = 0; attempt < 50 && !entry; attempt++) {
        entry = await fetch(`${siteOrigin}/`).catch(() => null);
        if (!entry)
            await new Promise(resolveWait => setTimeout(resolveWait, 50));
    }
    const entryBody = await entry.text();
    assert.equal(entry.status, 200);
    assert.equal(entry.headers.get('x-frame-options'), 'DENY');
    assert.match(entry.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(entry.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(entry.headers.get('cache-control'), 'no-cache');
    assert.match(entryBody, /<script type="module" src="public\/js\/app\.js"><\/script>/);
    assert.match(entryBody, /href="public\/style\.css"/);
    const sitePage = await context.newPage();
    sitePage.on('pageerror', error => errors.push(String(error)));
    await sitePage.goto(siteOrigin);
    await sitePage.waitForSelector('#modal[open] input[type=password]');
    assert.equal(await sitePage.title(), 'WhatsApp Archive Viewer');
    assert.deepEqual(errors, []);

    await context.close();
    console.log(JSON.stringify({ passed, php: true, catalogueSources: routes.catalogueCount, pageErrors: errors }, null, 2));
}
finally {
    siteServer?.kill('SIGTERM');
    await chmod(unreadableSource, 0o600).catch(() => {});
    await rm(addedSource, { recursive: true, force: true }).catch(() => {});
    await rm(outsideLink, { force: true }).catch(() => {});
    await browser.close();
    php.kill('SIGTERM');
    await Promise.race([once(php, 'exit'), new Promise(resolveWait => setTimeout(resolveWait, 3000))]);
    if (php.exitCode === null)
        php.kill('SIGKILL');
    await rm(gateRoot, { recursive: true, force: true });
}
