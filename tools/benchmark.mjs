#!/usr/bin/env node
/** A reproducible synthetic workload, not a universal browser performance claim. */
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { cpus, totalmem, platform, arch } from 'node:os';
import { spawnSync } from 'node:child_process';
import { writeFile, mkdir } from 'node:fs/promises';
import { parseText, decodeBytes } from '../public/js/core/parser.js';
import { ArchiveEngine } from '../public/js/core/engine.js';
function input(count) {
    const rows = new Array(count);
    for (let i = 0; i < count; i++) {
        const d = new Date(Date.UTC(2024, 0, 13, 0, i));
        rows[i] = `[${d.getUTCDate()}/${d.getUTCMonth() + 1}/${d.getUTCFullYear()}, ${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}] Person ${i % 12}: Entry ${i}${i % 997 === 0 ? ' inspection-needle' : ''}`;
    }
    return new TextEncoder().encode(rows.join('\n'));
}
if (process.argv[2] === '--child') {
    const count = Number(process.argv[3]);
    let bytes = input(count);
    global.gc?.();
    const started = performance.now();
    const hash = createHash('sha256').update(bytes).digest('hex'), decoded = decodeBytes(bytes);
    const parsed = parseText(decoded.text, { id: 'benchmark', hash, bytes: bytes.length, dateOrder: 'dmy', encoding: decoded.encoding });
    const engine = new ArchiveEngine([parsed]);
    const imported = performance.now();
    const result = engine.find({ query: 'inspection-needle' });
    const searched = performance.now();
    console.log(JSON.stringify({ sourceRecords: count, bytes: bytes.length, retainedRecords: engine.records.length, matchingRecords: result.total, importIncludingHashMs: +(imported - started).toFixed(3), firstSearchMs: +(searched - imported).toFixed(3), peakProcessMiB: +(process.resourceUsage().maxRSS / 1024).toFixed(2), heapUsedMiB: +(process.memoryUsage().heapUsed / 1048576).toFixed(2) }));
}
else {
    const runs = [];
    for (const count of [100000, 500000]) {
        const result = spawnSync(process.execPath, ['--expose-gc', import.meta.filename, '--child', String(count)], { encoding: 'utf8', maxBuffer: 1024 * 1024 });
        if (result.status !== 0)
            throw new Error(result.stderr || 'Benchmark failed');
        runs.push(JSON.parse(result.stdout));
    }
    const report = { recordedAt: new Date().toISOString(), node: process.version, platform: platform(), arch: arch(), cpu: cpus()[0]?.model, logicalCPUs: cpus().length, hostMemoryGiB: +(totalmem() / 1073741824).toFixed(2), method: 'One isolated process per synthetic size. Input construction precedes import timing. Peak RSS includes input construction, hash, parse, reconciliation, metrics and first search. No legacy baseline or browser speed claim.', runs };
    await mkdir('.test-build', { recursive: true });
    await writeFile('.test-build/benchmark.json', JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify(report, null, 2));
}
