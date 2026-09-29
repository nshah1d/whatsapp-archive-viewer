import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { discover, load, argumentsFor } from '../tools/chronicle.mjs';
const root = resolve(import.meta.dirname, '..');
const cli = (...args) => spawnSync(process.execPath, ['tools/chronicle.mjs', ...args], { cwd: root, encoding: 'utf8' });
const python = (...args) => spawnSync('python', args, { cwd: root, encoding: 'utf8' });
async function area(t) {
    const path = await mkdtemp(join(tmpdir(), 'chronicle-test-'));
    t.after(() => rm(path, { recursive: true, force: true }));
    return path;
}
const chat = '[13/08/2026, 09:00] Alex: =SUM(1)\n[13/08/2026, 09:01] Alex: original\n';
async function input(t, text = chat) {
    const path = await area(t), file = join(path, '_chat.txt');
    await writeFile(file, text);
    return { path, file };
}
const fixtureRecord = (index, body = `record-${index}`) => {
    const date = new Date(Date.UTC(2026, 7, 1, 0, 0, index));
    return `[${String(date.getUTCDate()).padStart(2, '0')}/${String(date.getUTCMonth() + 1).padStart(2, '0')}/${date.getUTCFullYear()}, ${String(date.getUTCHours()).padStart(2, '0')}:${String(date.getUTCMinutes()).padStart(2, '0')}:${String(date.getUTCSeconds()).padStart(2, '0')}] Alex: ${body}`;
};
test('CLI arguments reject unknown and missing values', () => {
    assert.throws(() => argumentsFor(['inspect', '--unsafe']));
    assert.throws(() => argumentsFor(['inspect', '--input']));
});
test('CLI help runs without source files', () => assert.equal(cli('--help').status, 0));
test('CLI discovery accepts 120 archive directories without parsing contents', async (t) => {
    const path = await area(t);
    for (let i = 0; i < 120; i++) {
        await mkdir(join(path, String(i)));
        await writeFile(join(path, String(i), '_chat.txt'), 'not parsed');
    }
    assert.equal((await discover(path)).files.length, 120);
});
test('CLI discovery skips symbolic links', async (t) => {
    const { path, file } = await input(t);
    await symlink(file, join(path, 'WhatsApp Chat alias.txt'));
    const result = await discover(path);
    assert.equal(result.files.length, 1);
    assert.equal(result.warnings.length, 1);
});
test('CLI direct inputs reject symbolic links', async (t) => {
    const { path, file } = await input(t);
    const link = join(path, 'link.txt');
    await symlink(file, link);
    await assert.rejects(load([link]), { code: 'FILE' });
});
test('CLI counts-only inspection excludes message text and participant names', async (t) => {
    const { file } = await input(t);
    const result = cli('inspect', '--input', file);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).records, 2);
    assert.ok(!result.stdout.includes('Alex'));
    assert.ok(!result.stdout.includes('SUM'));
});
test('CLI content exports require acknowledgement', async (t) => {
    const { file, path } = await input(t);
    const result = cli('export', '--input', file, '--output', join(path, 'x.jsonl'));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /ACKNOWLEDGEMENT/);
});
test('CLI exclusive export preserves an existing destination', async (t) => {
    const { file, path } = await input(t), out = join(path, 'out.jsonl');
    await writeFile(out, 'keep');
    const result = cli('export', '--input', file, '--output', out, '--acknowledge-content');
    assert.equal(result.status, 1);
    assert.equal(await readFile(out, 'utf8'), 'keep');
    assert.equal((await readdir(path)).filter(p => p.endsWith('.tmp')).length, 0);
});
test('CLI JSONL export retains exact formula-shaped message text', async (t) => {
    const { file, path } = await input(t), out = join(path, 'out.jsonl');
    assert.equal(cli('export', '--input', file, '--output', out, '--acknowledge-content').status, 0);
    const rows = (await readFile(out, 'utf8')).trim().split('\n').map(JSON.parse);
    assert.equal(rows.find(r => r.type === 'message').text, '=SUM(1)');
});
test('relational tables round-trip guarded and apostrophe-prefixed text', async (t) => {
    const { file, path } = await input(t, "=unresolved preamble\n[13/08/2026, 09:00] =Alex: =1+1\n[13/08/2026, 09:01] Alex: '=1+1\n"), tables = join(path, 'tables'), db = join(path, 'evidence.sqlite');
    const result = cli('export', '--input', file, '--format', 'tables', '--output', tables, '--acknowledge-content');
    assert.equal(result.status, 0, result.stderr);
    const loaded = python('tools/warehouse.py', tables, db);
    assert.equal(loaded.status, 0, loaded.stderr);
    const check = python('-c', "import sqlite3,sys,json; d=sqlite3.connect(sys.argv[1]);print(json.dumps(d.execute('select sender,message_text from messages order by wall_time').fetchall()));print(d.execute('select raw_text from unresolved').fetchone()[0])", db);
    assert.match(check.stdout, /\[\["=Alex", "=1\+1"\], \["Alex", "'=1\+1"\]\]/);
    assert.match(check.stdout, /=unresolved preamble/);
    assert.equal(python('tools/warehouse.py', tables, db).status, 1);
});
test('warehouse refuses modified table bytes before creating a database', async (t) => {
    const { file, path } = await input(t), tables = join(path, 'tables'), db = join(path, 'bad.sqlite');
    assert.equal(cli('export', '--input', file, '--format', 'tables', '--output', tables, '--acknowledge-content').status, 0);
    await writeFile(join(tables, 'messages.csv'), 'tampered');
    const result = python('tools/warehouse.py', tables, db);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Checksum mismatch/);
    assert.ok(!(await readdir(path)).includes('bad.sqlite'));
});
test('merged warehouse has 650 messages, 750 origins and two sources', async (t) => {
    const path = await area(t), tables = join(path, 'tables'), db = join(path, 'evidence.sqlite');
    const shared = Array.from({ length: 100 }, (_, index) => fixtureRecord(index, `shared-${index}`));
    const first = join(path, 'first.txt'), second = join(path, 'second.txt');
    await writeFile(first, [...shared, ...Array.from({ length: 300 }, (_, index) => fixtureRecord(100 + index))].join('\n'));
    await writeFile(second, [...shared, ...Array.from({ length: 250 }, (_, index) => fixtureRecord(400 + index))].join('\n'));
    const result = cli('export', '--input', first, '--input', second, '--date-order', 'dmy', '--merge', '--format', 'tables', '--output', tables, '--acknowledge-content');
    assert.equal(result.status, 0, result.stderr);
    const loaded = python('tools/warehouse.py', tables, db);
    assert.equal(loaded.status, 0, loaded.stderr);
    assert.deepEqual(JSON.parse(loaded.stdout), { sources: 2, records: 650, origins: 750 });
});
