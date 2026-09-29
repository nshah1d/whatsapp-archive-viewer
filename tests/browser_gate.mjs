import strictAssert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { once } from 'node:events';
import { server } from '../tools/preview.mjs';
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
const browser = await playwright.chromium.launch({ headless: true, executablePath, args: ['--no-sandbox'] });
const errors = [];

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = `http://127.0.0.1:${server.address().port}`;

const timestamp = index => {
    const date = index < 325 ? '13/08/2026' : '14/08/2026';
    const seconds = index % 86400;
    const hour = String(Math.floor(seconds / 3600)).padStart(2, '0');
    const minute = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
    const second = String(seconds % 60).padStart(2, '0');
    return `${date}, ${hour}:${minute}:${second}`;
};
function mainConversation() {
    const rows = [`[${timestamp(0)}] Alex created group`];
    for (let index = 1; index < 650; index++) {
        const text = index === 313 ? 'Booking ST-204 says 14:30.' : index === 649 ? 'All packed.' : `Message ${index}`;
        rows.push(`[${timestamp(index)}] ${index % 3 === 0 ? 'Alex Morgan' : index % 3 === 1 ? 'Maya Chen' : 'Sam Ellis'}: ${text}`);
    }
    return rows.join('\n');
}
const shortConversation = (name, count) => Array.from({ length: count }, (_, index) => `[13/08/2026, 09:${String(index % 60).padStart(2, '0')}:00] ${name}: ${name} message ${index}`).join('\n');

try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, acceptDownloads: true });
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(String(error)));
    await page.goto(origin);
    await page.waitForSelector('#fileInput', { state: 'attached' });
    await page.locator('#fileInput').setInputFiles([
        { name: 'The Saturday project.txt', mimeType: 'text/plain', buffer: Buffer.from(mainConversation()) },
        { name: 'Maya Chen.txt', mimeType: 'text/plain', buffer: Buffer.from(shortConversation('Maya Chen', 35)) },
        { name: 'Weekend plans.txt', mimeType: 'text/plain', buffer: Buffer.from(shortConversation('Weekend', 35)) },
        { name: 'House notes.txt', mimeType: 'text/plain', buffer: Buffer.from(shortConversation('House', 35)) },
        { name: 'The reading corner.txt', mimeType: 'text/plain', buffer: Buffer.from(shortConversation('Reader', 35)) },
        { name: 'Another chat.txt', mimeType: 'text/plain', buffer: Buffer.from(shortConversation('Another', 35)) },
    ]);
    await page.waitForFunction(() => document.getElementById('libraryMode')?.textContent === 'Local exports');
    await page.locator('.chat-item').filter({ hasText: 'The Saturday project' }).click();
    await page.waitForFunction(() => document.getElementById('chatTitle')?.textContent === 'The Saturday project');
    await page.waitForSelector('#messageList article');
    await page.locator('#settingsButton').click();
    await page.locator('#modal textarea').fill('Alex Morgan');
    await page.getByRole('button', { name: 'Save settings', exact: true }).click();

    assert.match(await page.locator('#chatSubtitle').innerText(), /649 messages/);
    assert.ok(await page.locator('.message.sent').count() > 0);
    assert.ok(await page.locator('#messageList article').count() <= 180);
    assert.equal(await page.locator('#drawer').isVisible(), false);
    assert.deepEqual(errors, []);

    const colours = await page.evaluate(() => ({
        accent: getComputedStyle(document.documentElement).getPropertyValue('--accent').trim(),
        outgoing: getComputedStyle(document.documentElement).getPropertyValue('--outgoing').trim(),
        columns: getComputedStyle(document.getElementById('shell')).gridTemplateColumns,
    }));
    assert.equal(colours.accent, '#00a884');
    assert.equal(colours.outgoing, '#005c4b');
    assert.equal(colours.columns.split(' ').length, 2);
    assert.ok(await page.locator('#library').isVisible());
    assert.ok(await page.locator('#reader').isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

    await page.locator('#firstMessage').click();
    await page.waitForSelector('article[data-index="0"]');
    assert.match(await page.locator('article[data-index="0"]').innerText(), /created group/);
    await page.locator('#lastMessage').click();
    await page.waitForSelector('article[data-index="649"]');
    assert.match(await page.locator('article[data-index="649"]').innerText(), /All packed/);

    await page.locator('#searchMessages').click();
    const search = page.getByRole('searchbox', { name: 'Search conversation', exact: true });
    await search.fill('ST-204');
    await page.waitForFunction(() => document.querySelector('.search-summary')?.textContent.includes('1 matching record'));
    await page.locator('.search-result').click();
    await page.waitForSelector('article[data-index="313"]');
    assert.ok(await page.locator('article[data-index="313"]').isVisible());

    await page.locator('#dateJumpButton').click();
    await page.locator('#modal input[type=date]').fill('2026-08-14');
    await page.getByRole('button', { name: 'Show conversation', exact: true }).click();
    await page.waitForTimeout(100);
    assert.match(await page.locator('#messageList').innerText(), /14 Aug 2026/);

    await page.locator('#showInsights').click();
    await page.waitForSelector('.metric-hero');
    assert.equal(await page.locator('.metric-hero strong').innerText(), '649');
    const activityCopy = (await page.locator('#drawer').innerText()).toLowerCase();
    for (const forbidden of ['sentiment', 'relationship score', 'emotion score', 'personality'])
        assert.equal(activityCopy.includes(forbidden), false);
    await page.locator('#closeDrawer').click();

    await page.locator('#showMedia').click();
    await page.waitForSelector('.empty-state');
    assert.equal(await page.locator('.media-card').count(), 0);
    await page.locator('#closeDrawer').click();

    await page.locator('#showSources').click();
    await page.waitForSelector('.source-card');
    assert.match(await page.locator('#drawer').innerText(), /650 entries in this export/);
    assert.match(await page.locator('#drawer').innerText(), /Dates read as day, month, year, detected from the export/);
    await page.locator('#closeDrawer').click();

    await mkdir(resolve('.test-build'), { recursive: true });
    await page.screenshot({ path: resolve('.test-build/reader-desktop.png'), fullPage: true });
    await page.locator('#themeToggle').click();
    await page.waitForTimeout(300);
    const light = await page.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        avatar: getComputedStyle(document.querySelector('.chat-item .avatar')).backgroundColor,
        header: getComputedStyle(document.querySelector('.conversation-header')).backgroundColor,
        list: getComputedStyle(document.querySelector('.library')).backgroundColor,
    }));
    assert.equal(light.theme, 'light');
    assert.ok(['rgb(223, 229, 231)', 'rgb(219, 232, 246)', 'rgb(226, 238, 216)', 'rgb(240, 225, 240)', 'rgb(244, 232, 214)'].includes(light.avatar), 'Light theme kept a dark avatar: ' + light.avatar);
    assert.equal(light.header, 'rgb(240, 242, 245)');
    assert.equal(light.list, 'rgb(255, 255, 255)');
    assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), '#ffffff');
    await page.screenshot({ path: resolve('.test-build/reader-desktop-light.png'), fullPage: true });
    await page.locator('#themeToggle').click();
    assert.equal(await page.locator('meta[name="theme-color"]').getAttribute('content'), '#111b21');

    for (let index = 0; index < 16; index++) {
        const title = index % 2 === 0 ? 'Maya Chen' : 'The Saturday project';
        await page.locator('.chat-item').filter({ hasText: title }).first().click();
        await page.waitForFunction(expected => document.getElementById('chatTitle')?.textContent === expected, title);
        assert.ok(await page.locator('#messageList article').count() <= 165);
    }
    await page.locator('.chat-item').filter({ hasText: 'Maya Chen' }).click();
    await page.locator('.chat-item').filter({ hasText: 'Weekend plans' }).click();
    await page.locator('.chat-item').filter({ hasText: 'House notes' }).click();
    await page.waitForFunction(() => document.getElementById('chatTitle')?.textContent === 'House notes');
    assert.ok(await page.locator('*').count() < 4000);
    assert.deepEqual(errors, []);
    await page.locator('.chat-item').filter({ hasText: 'The Saturday project' }).first().click();
    await page.waitForFunction(() => document.getElementById('chatTitle')?.textContent === 'The Saturday project');

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(100);
    assert.equal(await page.locator('#library').isVisible(), false);
    assert.ok(await page.locator('#reader').isVisible());
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.locator('#showInsights').click();
    assert.ok(await page.evaluate(() => document.querySelector('#drawer').matches(':modal')));
    const mobilePanel = await page.evaluate(() => {
        const drawer = document.getElementById('drawer').getBoundingClientRect();
        const header = document.querySelector('.drawer-header').getBoundingClientRect();
        const tabs = document.querySelector('.drawer-tabs').getBoundingClientRect();
        return { drawerTop: drawer.top, headerTop: header.top, headerBottom: header.bottom, tabsTop: tabs.top };
    });
    assert.equal(mobilePanel.drawerTop, 0);
    assert.equal(mobilePanel.headerTop, 0);
    assert.ok(mobilePanel.headerBottom <= mobilePanel.tabsTop + 1);
    await page.screenshot({ path: resolve('.test-build/reader-mobile.png'), fullPage: true });

    await context.close();
    console.log(JSON.stringify({ passed, pageErrors: errors, screenshots: ['.test-build/reader-desktop.png', '.test-build/reader-desktop-light.png', '.test-build/reader-mobile.png'] }, null, 2));
}
finally {
    await browser.close();
    server.close();
}
