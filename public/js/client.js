/**
 * Promise interface to one parser worker. Each open conversation and each source searched
 * across the library gets its own client, so ending one never disturbs another. A request
 * running longer than two minutes, or a worker error, terminates the worker and rejects
 * every waiting request.
 */
export class WorkerClient {
    constructor() {
        this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'chronicle-archive' });
        this.pending = new Map();
        this.sequence = 0;
        this.closed = false;
        this.worker.onmessage = ({ data }) => {
            const p = this.pending.get(data.id);
            if (!p)
                return;
            if (data.progress) {
                p.progress?.(data.progress);
                return;
            }
            this.pending.delete(data.id);
            clearTimeout(p.timer);
            if (data.error) {
                const e = Object.assign(new Error(data.error.message), data.error);
                p.reject(e);
            }
            else
                p.resolve(data.result);
        };
        this.worker.onerror = event => {
            this.terminate(new Error(event.message || 'The parser worker failed. Check that this host serves JavaScript modules correctly.'));
        };
        this.worker.onmessageerror = () => this.terminate(new Error('The worker returned unreadable data.'));
    }
    request(op, args = {}, progress) {
        if (this.closed)
            return Promise.reject(new DOMException('Operation cancelled.', 'AbortError'));
        const id = ++this.sequence;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => this.terminate(new Error('Processing exceeded the two-minute operation limit. Read smaller source groups.')), 120000);
            this.pending.set(id, { resolve, reject, progress, timer });
            try {
                this.worker.postMessage({ id, op, args });
            }
            catch (error) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(error);
            }
        });
    }
    terminate(reason = new DOMException('Operation cancelled.', 'AbortError')) {
        if (this.closed)
            return;
        this.closed = true;
        this.worker.terminate();
        for (const p of this.pending.values()) {
            clearTimeout(p.timer);
            p.reject(reason);
        }
        this.pending.clear();
    }
}
