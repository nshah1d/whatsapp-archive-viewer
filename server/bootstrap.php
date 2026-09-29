<?php
declare(strict_types=1);
namespace Chronicle;

const VERSION = '1.0.0';
/** An expected failure with the HTTP status to answer with. Its message is safe to show to the client. */
final class HttpError extends \RuntimeException {
    public function __construct(public int $status, public string $errorCode, string $message) {
        parent::__construct($message);
    }
}
function fail(int $status, string $code, string $message): never {
    throw new HttpError($status, $code, $message);
}
function respond(array $data, int $status = 200): never {
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
    exit;
}
/** True when a canonical path is the root itself or lies beneath it. */
function inside(string $path, string $root): bool {
    return $path === $root || str_starts_with($path, $root . DIRECTORY_SEPARATOR);
}
/**
 * Loads the private configuration over the defaults in config.example.php and refuses to
 * serve (503) unless the key, authentication mode, directories and limits are valid. The
 * archive may contain the application, as when a site root holds the exports, but neither
 * the archive nor the state directory may sit inside the public document root.
 *
 * @return array<string, mixed>
 */
function config(): array {
    $file = __DIR__ . '/config.php';
    if (!is_file($file) || is_link($file)) fail(503, 'SETUP', 'The private WhatsApp Archive Viewer configuration is missing.');
    $c = require $file;
    if (!is_array($c)) fail(503, 'SETUP', 'The private WhatsApp Archive Viewer configuration is invalid.');
    $c += require __DIR__ . '/config.example.php';
    if (!preg_match('/^[a-f0-9]{64}$/i', (string)$c['app_key'])) fail(503, 'SETUP', 'Configure a private application key before opening this library.');
    if (!in_array($c['auth_mode'], ['password', 'remote_user'], true)) fail(503, 'SETUP', 'Choose a supported authentication mode.');
    if ($c['auth_mode'] === 'password' && password_get_info((string)$c['password_hash'])['algoName'] === 'unknown') fail(503, 'SETUP', 'Configure a password hash before opening this library.');
    foreach (['archive_root', 'state_root'] as $key) {
        $path = realpath((string)$c[$key]);
        if ($path === false || !is_dir($path)) fail(503, 'SETUP', 'A configured private directory is unavailable.');
        $c[$key] = rtrim($path, DIRECTORY_SEPARATOR);
    }
    $public = realpath(CHRONICLE_PUBLIC_ROOT);
    if ($public === false || inside($c['archive_root'], $public) || inside($c['state_root'], $public)) fail(503, 'PUBLIC_ROOT', 'Archive and state directories must be outside the public web directory.');
    if (inside($c['archive_root'], $c['state_root'])) fail(503, 'SETUP', 'The archive root cannot be the state directory or live inside it.');
    if (!is_readable($c['archive_root']) || !is_writable($c['state_root'])) fail(503, 'PERMISSIONS', 'The service cannot read the archive or write its private state.');
    foreach (['idle_seconds', 'absolute_seconds', 'rescan_seconds', 'scan_depth', 'max_entries', 'max_sources', 'max_files_per_source', 'max_transcript_bytes', 'max_media_bytes'] as $key) {
        if (!is_int($c[$key]) || $c[$key] < 1) fail(503, 'SETUP', 'A configured service limit is invalid.');
    }
    if ($c['scan_depth'] > 32 || $c['max_sources'] > 100000 || $c['max_entries'] > 1000000 || $c['max_files_per_source'] > 100000) fail(503, 'SETUP', 'A configured catalogue limit exceeds the supported range.');
    return $c;
}
/** Refuses a state path that is a symbolic link, which could redirect writes outside the state directory. */
function privateFile(string $path): void {
    if (is_link($path)) fail(503, 'STATE', 'A private state path is a symbolic link.');
}
/**
 * Takes an exclusive lock, waiting up to ten seconds before answering 503 BUSY.
 *
 * @return resource
 */
function lockFile(string $path) {
    privateFile($path);
    $h = fopen($path, 'c+');
    if ($h === false) fail(503, 'STATE', 'Private state could not be opened.');
    chmod($path, 0600);
    $until = microtime(true) + 10;
    do {
        if (flock($h, LOCK_EX | LOCK_NB)) return $h;
        usleep(50000);
    } while (microtime(true) < $until);
    fclose($h);
    fail(503, 'BUSY', 'The library is busy. Try again shortly.');
}
/** Replaces a private JSON state file through a temporary file and rename, so a reader never sees half a file. */
function atomicJSON(string $path, array $data): void {
    privateFile($path);
    $tmp = tempnam(dirname($path), '.chronicle-');
    if ($tmp === false) fail(503, 'STATE', 'A private state file could not be created.');
    try {
        chmod($tmp, 0600);
        $json = json_encode($data, JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
        if (file_put_contents($tmp, $json, LOCK_EX) !== strlen($json) || !rename($tmp, $path)) fail(503, 'STATE', 'Private state could not be committed.');
    } finally {
        if (is_file($tmp)) unlink($tmp);
    }
}
/** Reads a private JSON state file. A missing, unreadable or malformed file returns null and is rebuilt by the caller. */
function readJSON(string $path, int $maxBytes = 67108864): ?array {
    privateFile($path);
    if (!is_file($path)) return null;
    if (filesize($path) > $maxBytes) fail(503, 'STATE_LIMIT', 'A private cache exceeds the supported size.');
    $text = file_get_contents($path);
    if ($text === false) return null;
    try { $data = json_decode($text, true, 512, JSON_THROW_ON_ERROR); }
    catch (\JsonException) { return null; }
    return is_array($data) ? $data : null;
}
/** A valid UTF-8 relative path with no control character, backslash, absolute start, empty, `.` or `..` segment. */
function relativeSafe(string $relative): bool {
    if ($relative === '' || strlen($relative) > 4096 || preg_match('/[\x00-\x1f\x7f\\\\]/', $relative) || str_starts_with($relative, '/') || !preg_match('//u', $relative)) return false;
    foreach (explode('/', $relative) as $part) if ($part === '' || $part === '.' || $part === '..') return false;
    return true;
}
/**
 * Resolves a relative path to a readable regular file inside the archive. Every component is
 * checked for a symbolic link before the canonical path is compared with the archive root.
 */
function archivePath(array $c, string $relative): string {
    if (!relativeSafe($relative)) fail(404, 'FILE', 'The requested archive file is unavailable.');
    $path = $c['archive_root'];
    foreach (explode('/', $relative) as $part) {
        $path .= DIRECTORY_SEPARATOR . $part;
        if (is_link($path)) fail(404, 'SYMLINK', 'Symbolic links are excluded from the archive.');
    }
    $real = realpath($path);
    if ($real === false || !inside($real, $c['archive_root']) || !is_file($real) || !is_readable($real)) fail(404, 'FILE', 'The requested archive file is unavailable.');
    return $real;
}
/** Opaque identifier for an archive path: an HMAC under the application key, so identifiers reveal no names. */
function identity(array $c, string $relative): string {
    return hash_hmac('sha256', $relative, hex2bin($c['app_key']));
}
/** A file revision from its device, inode, size and times. Any replacement or edit changes it. */
function signature(array $s): string {
    return hash('sha256', implode(':', [$s['dev'], $s['ino'], $s['size'], $s['mtime'], $s['ctime']]));
}
/** Whether a filename is a transcript: a configured name, or `WhatsApp Chat*.txt` when detect_android_names is on. */
function transcriptName(array $c, string $name): bool {
    foreach ($c['transcript_names'] as $allowed) if (strcasecmp((string)$allowed, $name) === 0) return true;
    return $c['detect_android_names'] && preg_match('/^WhatsApp Chat.*\.txt$/i', $name) === 1;
}
/** The source fields a client may see; the archive-relative path is never sent. */
function sourcePublic(array $s): array {
    return array_intersect_key($s, array_flip(['id', 'title', 'filename', 'size', 'modified', 'revision']));
}

// Service responses are private data: never cached, never framed, never indexed, and
// sandboxed if a browser is ever pointed at one directly.
header('Cache-Control: private, no-store, max-age=0');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header('X-Frame-Options: DENY');
header("Content-Security-Policy: default-src 'none'; frame-ancestors 'none'; sandbox");
header('X-Robots-Tag: noindex, nofollow, noarchive, nosnippet');
ini_set('display_errors', '0');
set_error_handler(static function (int $severity, string $message, string $file, int $line): bool {
    if (!(error_reporting() & $severity)) return false;
    throw new \ErrorException($message, 0, $severity, $file, $line);
});
try {
    if (PHP_VERSION_ID < 80200 || PHP_INT_SIZE < 8) fail(503, 'RUNTIME', 'WhatsApp Archive Viewer requires 64-bit PHP 8.2 or later.');
    $config = config();
    require __DIR__ . '/auth.php';
    require __DIR__ . '/catalogue.php';
    require __DIR__ . '/files.php';
    startSession($config);
    $action = $_GET['action'] ?? 'status';
    if (!is_string($action)) fail(400, 'ACTION', 'Invalid operation.');
    $method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
    if (in_array($action, ['login', 'logout', 'scan'], true)) {
        if ($method !== 'POST') fail(405, 'METHOD', 'Use POST for this operation.');
        requireCSRF();
    } elseif (!in_array($method, ['GET', 'HEAD'], true)) fail(405, 'METHOD', 'Use GET for this operation.');
    if ($action === 'status') respond(['version' => VERSION, 'authenticated' => authenticated($config), 'csrf' => $_SESSION['csrf'], 'authMode' => $config['auth_mode']]);
    if ($action === 'login') login($config);
    if ($action === 'logout') logout($config);
    if (!authenticated($config)) fail(401, 'AUTH', 'Sign in to open this private library.');
    // Release the session lock before scanning or streaming media.
    session_write_close();
    if ($action === 'catalogue' || $action === 'scan') {
        $catalogue = catalogue($config, $action === 'scan');
        respond(['version' => VERSION, 'revision' => $catalogue['revision'], 'sources' => array_map(__NAMESPACE__ . '\\sourcePublic', array_values($catalogue['sources'])), 'warnings' => $catalogue['warnings'], 'scannedAt' => $catalogue['created']]);
    }
    $source = getSource($config, queryID('id', $action === 'media' ? 'source' : 'id'));
    if ($action === 'source') {
        $inventory = inventory($config, $source);
        respond(sourcePublic($source) + ['files' => array_map(static fn(array $f): array => array_intersect_key($f, array_flip(['id', 'name', 'size'])), array_values($inventory))]);
    }
    if ($action === 'transcript') streamTranscript($config, $source);
    if ($action === 'media') streamMedia($config, $source, queryID('file'));
    fail(404, 'ACTION', 'Unknown operation.');
} catch (HttpError $e) {
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    respond(['code' => $e->errorCode, 'error' => $e->getMessage()], $e->status);
} catch (\Throwable $e) {
    if (session_status() === PHP_SESSION_ACTIVE) session_write_close();
    // Keep absolute paths and exception text out of both HTTP and routine logs.
    error_log('WhatsApp Archive Viewer service failure: ' . get_class($e));
    respond(['code' => 'SERVICE', 'error' => 'The private archive service could not complete this request. Check its permissions and configuration.'], 500);
}
