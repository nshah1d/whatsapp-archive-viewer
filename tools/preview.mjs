/**
 * Serves public/ on 127.0.0.1 with the production security headers, for reading local
 * exports. PHP routes answer 503, so the server library is not available here.
 */
import http from 'node:http';
import { readFile, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, extname, sep } from 'node:path';
const root = await realpath(fileURLToPath(new URL('../public/', import.meta.url)));
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.wav': 'audio/wav' };
export const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
        if (!['GET', 'HEAD'].includes(req.method)) {
            res.writeHead(405);
            res.end();
            return;
        }
        const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
        if (pathname.endsWith('.php')) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ code: 'PREVIEW_ONLY', error: 'Static preview. Use PHP for the directory-backed library.' }));
            return;
        }
        const parts = pathname.split('/');
        if (parts.some(p => p.startsWith('.') || p.includes('\\') || p.includes('\0'))) {
            res.writeHead(403);
            res.end();
            return;
        }
        const path = await realpath(resolve(root, '.' + pathname + (pathname.endsWith('/') ? 'index.html' : '')));
        if (!path.startsWith(root + sep) || !mime[extname(path)]) {
            res.writeHead(403);
            res.end();
            return;
        }
        const data = await readFile(path);
        res.writeHead(200, { 'Content-Type': mime[extname(path)], 'Content-Length': data.length });
        res.end(req.method === 'HEAD' ? undefined : data);
    }
    catch {
        res.writeHead(404);
        res.end('Not found');
    }
});
if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const port = Number(process.env.PORT || 4173);
    server.listen(port, '127.0.0.1', () => console.log(`Chronicle static preview: http://127.0.0.1:${server.address().port}/\nPHP directory discovery is not part of this preview server.`));
}
