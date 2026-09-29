<?php
declare(strict_types=1);
namespace Chronicle;

/** Sends a transcript as plain text, refusing with 409 when it changed since the client read its revision. */
function streamTranscript(array $c, array $source): never {
    if ($source['size'] > $c['max_transcript_bytes']) fail(413, 'SOURCE_LIMIT', 'This transcript exceeds the configured size limit.');
    $revision = $_GET['revision'] ?? '';
    if (!is_string($revision) || ($revision !== '' && !hash_equals($source['revision'], $revision))) fail(409, 'SOURCE_CHANGED', 'This export changed after it was selected. Refresh and reopen the conversation.');
    streamFile($c, $source['relative'], 'text/plain; charset=utf-8', true, $source['filename'], $c['max_transcript_bytes'], false);
}
/**
 * Sends one attachment. The type is detected from the file's bytes; only the listed image,
 * video and audio types are served inline, and everything else is a download, so an HTML or
 * SVG file in an export can never run on this origin.
 */
function streamMedia(array $c, array $source, string $id): never {
    $files = inventory($c, $source);
    if (!isset($files[$id])) fail(404, 'MEDIA', 'The attachment is absent from this export.');
    $file = $files[$id];$path = archivePath($c, $file['relative']);
    $mime = (new \finfo(FILEINFO_MIME_TYPE))->file($path) ?: 'application/octet-stream';
    $inline = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'video/mp4', 'video/webm', 'video/quicktime', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/wav', 'audio/x-wav', 'audio/webm', 'audio/aac'];
    $download = ($_GET['download'] ?? '') === '1' || !in_array($mime, $inline, true);
    streamFile($c, $file['relative'], $download ? 'application/octet-stream' : $mime, $download, $file['name'], $c['max_media_bytes'], true);
}
/**
 * Parses a single byte range per RFC 9110 section 14.2
 * (https://www.rfc-editor.org/rfc/rfc9110#section-14.2), including the suffix form.
 * Multiple or malformed ranges fail with 416.
 *
 * @return array{0: int, 1: int}|null
 */
function byteRange(?string $header, int $size): ?array {
    if ($header === null || $header === '') return null;
    if ($size === 0 || preg_match('/^bytes=(\d*)-(\d*)$/D', $header, $m) !== 1 || ($m[1] === '' && $m[2] === '') || strlen($m[1]) > 18 || strlen($m[2]) > 18) fail(416, 'RANGE', 'The byte range cannot be served.');
    if ($m[1] === '') { $suffix = (int)$m[2];if ($suffix < 1) fail(416, 'RANGE', 'The byte range cannot be served.');$start = max(0, $size - $suffix);$end = $size - 1; }
    else { $start = (int)$m[1];$end = $m[2] === '' ? $size - 1 : min((int)$m[2], $size - 1); }
    if ($start >= $size || $end < $start) fail(416, 'RANGE', 'The byte range cannot be served.');
    return [$start, $end];
}
/** Streams a file in 64 KiB chunks with its disposition, length and, where allowed, one byte range. */
function streamFile(array $c, string $relative, string $mime, bool $download, string $name, int $maxBytes, bool $ranges): never {
    $path = archivePath($c, $relative);$handle = fopen($path, 'rb');
    if ($handle === false) fail(404, 'FILE', 'The archive file cannot be read.');
    try {
        $stat = fstat($handle);$size = $stat['size'];
        if ($size > $maxBytes) fail(413, 'FILE_LIMIT', 'The file exceeds the configured size limit.');
        // Check the opened inode against the validated path. The archive directory
        // must still be read-only to the web user; this is not an OS sandbox.
        clearstatcache(true, $path);$now = stat($path);
        if ($now === false || $now['ino'] !== $stat['ino'] || $now['dev'] !== $stat['dev'] || is_link($path)) fail(409, 'FILE_CHANGED', 'The archive changed during this request. Try again.');
        $rangeHeader = $_SERVER['HTTP_RANGE'] ?? null;
        if ($rangeHeader !== null && !is_string($rangeHeader)) fail(416, 'RANGE', 'The byte range is invalid.');
        try { $range = $ranges ? byteRange($rangeHeader, $size) : null; }
        catch (HttpError $e) { header('Content-Range: bytes */' . $size);throw $e; }
        [$start, $end] = $range ?? [0, $size - 1];$length = max(0, $end - $start + 1);
        $ascii = preg_replace('/[^A-Za-z0-9._ -]/', '_', $name);$ascii = substr($ascii ?: 'archive-file', 0, 180);
        header('Content-Type: ' . $mime);
        header('Content-Disposition: ' . ($download ? 'attachment' : 'inline') . '; filename="' . $ascii . '"; filename*=UTF-8\'\'' . rawurlencode($name));
        header('Content-Length: ' . $length);
        if ($ranges) header('Accept-Ranges: bytes');
        if ($range !== null) { http_response_code(206);header("Content-Range: bytes $start-$end/$size"); }
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'HEAD') exit;
        if ($start > 0 && fseek($handle, $start, SEEK_SET) !== 0) fail(500, 'SEEK', 'The file could not be positioned for reading.');
        $remaining = $length;
        while ($remaining > 0 && !connection_aborted()) {
            $chunk = fread($handle, min(65536, $remaining));
            if ($chunk === false || $chunk === '') break;
            echo $chunk;$remaining -= strlen($chunk);
        }
        exit;
    } finally { fclose($handle); }
}
