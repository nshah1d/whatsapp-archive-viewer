/** Native Node ESM bridge around the unchanged production worker module. */
import { parentPort, workerData } from 'node:worker_threads';
globalThis.self = { location: { href: workerData?.base || 'http://127.0.0.1/worker.js', origin: new URL(workerData?.base || 'http://127.0.0.1/worker.js').origin }, postMessage: message => parentPort.postMessage(message) };
await import('../public/js/worker.js');
parentPort.on('message', data => self.onmessage({ data }));
