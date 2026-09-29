#!/usr/bin/env node
/**
 * Static checks that need only Node, such as JavaScript syntax, JSON validity, no runtime
 * dependencies, no unsafe DOM construction, the reader's required controls and local assets,
 * and no private configuration in the tree. PHP is checked separately by tests/php_gate.mjs.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { resolve, join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
const root = resolve(import.meta.dirname, '..'), checks = [];
function check(name, result) {
    if (!result)
        throw new Error('Check failed: ' + name);
    checks.push(name);
}
async function walk(path) {
    const out = [];
    for (const e of await readdir(path, { withFileTypes: true })) {
        if (e.name.startsWith('.') || e.name === 'dist' || e.name === '__pycache__')
            continue;
        const p = join(path, e.name);
        if (e.isDirectory())
            out.push(...await walk(p));
        else
            out.push(p);
    }
    return out;
}
const files = await walk(root);
const scripts = files.filter(p => /\.(js|mjs)$/.test(p));
for (const file of scripts) {
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    check('JavaScript syntax: ' + relative(root, file), result.status === 0);
}
for (const file of files.filter(p => p.endsWith('.json'))) {
    JSON.parse(await readFile(file, 'utf8'));
}
check('JSON documents parse', true);
check('No runtime dependencies declared', !Object.keys(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).dependencies || {}).length);
check('No font files packaged', !files.some(p => /\.(woff2?|otf|ttf)$/i.test(p)));
const js = (await Promise.all(scripts.filter(p => p.includes('/public/js/')).map(p => readFile(p, 'utf8')))).join('\n');
check('No innerHTML, document.write, eval or inline handler generation', !/(?:\.innerHTML\s*=|document\.write\s*\(|\beval\s*\(|new Function\s*\()/m.test(js));
check('No remote runtime/font dependencies', !/(?:fonts\.googleapis|fonts\.gstatic|cdnjs|cdn\.jsdelivr|unpkg\.com)/.test(js + await readFile(join(root, 'public/style.css'), 'utf8')));
const html = await readFile(join(root, 'public/index.html'), 'utf8');
check('Private reader excludes indexing', html.includes('noindex, nofollow'));
check('Viewport allows zoom', !html.includes('maximum-scale') && !html.includes('user-scalable=no'));
check('Reader has no public showcase link', !/showcase/i.test(html));
for (const id of ['library', 'chatList', 'reader', 'messageList', 'timelineRange', 'dateJumpButton', 'drawer', 'modal'])
    check('Required reader control exists: ' + id, html.includes(`id="${id}"`));
const interfaceCopy = (html + '\n' + await readFile(join(root, 'public/js/app.js'), 'utf8')).toLowerCase();
for (const phrase of ['no sentiment', 'relationship scores', 'emotion scores', 'personality judgement', 'ai service'])
    check('No defensive interface claim: ' + phrase, !interfaceCopy.includes(phrase));
check('Module worker is production path', (await readFile(join(root, 'public/js/client.js'), 'utf8')).includes("type: 'module'"));
const schema = JSON.parse(await readFile(join(root, 'public/schema/chronicle-record.schema.json'), 'utf8'));
const pattern = schema.allOf[0].then.properties.wall_time.pattern;
check('Schema timestamp expression matches civil timestamps', new RegExp(pattern).test('2026-08-13T12:30:00'));
for (const name of ['public/demo', 'public/showcase.html', 'public/showcase.css', 'public/docs', 'public/llms.txt', 'public/release-facts.json', 'evidence', 'tools/build-showcase.mjs', 'tools/make-fixtures.mjs', 'tools/offline-harness.mjs', 'tests/browser.py', 'tests/showcase.py', 'tests/publication.test.mjs'])
    check('No publication-only surface: ' + name, !(await stat(join(root, name)).catch(() => null)));
for (const file of files.filter(p => p.includes('/public/') && p.endsWith('.html'))) {
    const text = await readFile(file, 'utf8');
    for (const m of text.matchAll(/(?:href|src)="([^"#]+)(?:#[^"]*)?"/g)) {
        if (/^(?:https?:|mailto:|data:)/.test(m[1]))
            continue;
        const path = resolve(file, '..', m[1].split('?')[0]);
        check('Local asset exists: ' + relative(root, file) + ' -> ' + m[1], (await stat(path).catch(() => null))?.isFile());
    }
}
for (const name of ['server/config.php', 'public/config.js'])
    check('No actual configuration: ' + name, !(await stat(join(root, name)).catch(() => null)));
console.log(JSON.stringify({ passed: checks.length, phpExecuted: false, checks }, null, 2));
