import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { server } from '../tools/preview.mjs';

const toolsRoot = process.env.CHRONICLE_BROWSER_TOOLS;
const require = createRequire(import.meta.url);
const playwright = toolsRoot
    ? require(resolve(toolsRoot, 'node_modules/playwright'))
    : require('playwright');
const executablePath = process.env.CHRONICLE_CHROMIUM || undefined;
const browser = await playwright.chromium.launch({
    headless: true,
    executablePath,
    args: ['--no-sandbox', '--enable-precise-memory-info'],
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

function archive(count) {
    const rows = new Array(count);
    for (let index = 0; index < count; index++)
        rows[index] = `[13/08/2026, 09:00] Person ${index % 12}: record-${index}${index === count - 1 ? ' final-needle' : ''}`;
    return Buffer.from(rows.join('\n'));
}

const results = [];
async function chromiumRSS() {
    const session = await browser.newBrowserCDPSession();
    const { processInfo } = await session.send('SystemInfo.getProcessInfo');
    await session.detach();
    let kib = 0;
    for (const process of processInfo) {
        const status = await readFile(`/proc/${process.id}/status`, 'utf8').catch(() => '');
        const match = /^VmRSS:\s+(\d+) kB$/m.exec(status);
        if (match)
            kib += Number(match[1]);
    }
    return +(kib / 1024).toFixed(2);
}
try {
    for (const count of [100000, 500000]) {
        const input = archive(count);
        const errors = [];
        const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(String(error)));
        await page.goto(origin);
        await page.waitForSelector('#fileInput', { state: 'attached' });
        const started = performance.now();
        await page.locator('#fileInput').setInputFiles({ name: `large-${count}.txt`, mimeType: 'text/plain', buffer: input });
        await page.waitForFunction(() => document.getElementById('libraryMode')?.textContent === 'Local exports');
        await page.locator('.chat-item').first().click();
        await page.waitForFunction(expected => document.getElementById('chatSubtitle')?.textContent.includes(expected), count.toLocaleString('en-GB'));
        const loaded = performance.now();
        assert.ok(await page.locator('#messageList article').count() <= 180);
        await page.locator('#searchMessages').click();
        await page.getByRole('searchbox', { name: 'Search conversation', exact: true }).fill('final-needle');
        await page.waitForFunction(() => document.querySelector('.search-summary')?.textContent.includes('1 matching record'));
        const searched = performance.now();
        assert.deepEqual(errors, []);
        const memory = await page.evaluate(() => ({
            usedJSHeapSize: performance.memory?.usedJSHeapSize ?? null,
            totalJSHeapSize: performance.memory?.totalJSHeapSize ?? null,
            domArticles: document.querySelectorAll('#messageList article').length,
            domNodes: document.querySelectorAll('*').length,
        }));
        const chromiumRssMiB = await chromiumRSS();
        const result = {
            records: count,
            bytes: input.length,
            browserLoadMs: +(loaded - started).toFixed(1),
            firstSearchMs: +(searched - loaded).toFixed(1),
            usedJSHeapMiB: memory.usedJSHeapSize === null ? null : +(memory.usedJSHeapSize / 1048576).toFixed(2),
            totalJSHeapMiB: memory.totalJSHeapSize === null ? null : +(memory.totalJSHeapSize / 1048576).toFixed(2),
            chromiumRssMiB,
            domArticles: memory.domArticles,
            domNodes: memory.domNodes,
        };
        await context.close();
        await new Promise(resolveWait => setTimeout(resolveWait, 500));
        result.afterCloseChromiumRssMiB = await chromiumRSS();
        assert.ok(result.browserLoadMs < 30000);
        assert.ok(result.firstSearchMs < 5000);
        assert.ok(result.chromiumRssMiB < 2048);
        assert.ok(result.afterCloseChromiumRssMiB < 700);
        results.push(result);
    }
    await mkdir(resolve('.test-build'), { recursive: true });
    const report = { browser: browser.version(), results };
    await writeFile(resolve('.test-build/browser-performance.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
}
finally {
    await browser.close();
    server.close();
}
