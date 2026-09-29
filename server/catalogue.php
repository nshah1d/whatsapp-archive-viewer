<?php
declare(strict_types=1);
namespace Chronicle;

// Raising this discards catalogues cached by an earlier discovery rule.
const CATALOGUE_SCHEMA = 2;

/**
 * Lists every transcript in the archive with its identifier, title, size and revision. The
 * result is cached in the state directory for rescan_seconds and rebuilt under a lock; a
 * failed walk throws before the cache is written, so the previous catalogue file is kept.
 * The application's own folders are skipped silently. Symbolic links, unsafe names and
 * folders deeper than scan_depth are skipped and counted in one warning.
 */
function catalogue(array $c, bool $force = false): array {
    $path = $c['state_root'] . '/catalogue.json';
    $configHash = hash('sha256', json_encode([CATALOGUE_SCHEMA, $c['archive_root'], $c['app_key'], $c['transcript_names'], $c['detect_android_names'], $c['scan_depth']], JSON_THROW_ON_ERROR));
    // The application may be installed inside the archive root, as on a host whose site root
    // holds the exports. Its own directories are never archive content and are not reported.
    $application = array_filter([realpath(CHRONICLE_PUBLIC_ROOT), realpath(__DIR__), $c['state_root']]);
    $cached = readJSON($path);
    if (!$force && $cached !== null && ($cached['configHash'] ?? '') === $configHash && time() - (int)($cached['created'] ?? 0) < $c['rescan_seconds']) return $cached;
    $lock = lockFile($c['state_root'] . '/catalogue.lock');
    try {
        $cached = readJSON($path);
        if (!$force && $cached !== null && ($cached['configHash'] ?? '') === $configHash && time() - (int)($cached['created'] ?? 0) < $c['rescan_seconds']) return $cached;
        $sources = []; $warnings = []; $visited = 0; $excluded = 0;
        $walk = function (string $directory, string $relative, int $depth) use (&$walk, &$sources, &$warnings, &$visited, &$excluded, $c, $application): void {
            if (!is_readable($directory)) fail(503, 'SCAN_READ', 'A directory in the configured archive cannot be read. The previous catalogue was retained.');
            $handle = opendir($directory);
            if ($handle === false) fail(503, 'SCAN_READ', 'An archive directory could not be opened.');
            try {
                while (($name = readdir($handle)) !== false) {
                    if ($name === '.' || $name === '..' || str_starts_with($name, '.')) continue;
                    if (++$visited > $c['max_entries']) fail(413, 'CATALOGUE_LIMIT', 'The archive exceeds the configured entry limit. The previous catalogue was retained.');
                    $rel = $relative === '' ? $name : $relative . '/' . $name;
                    $path = $directory . DIRECTORY_SEPARATOR . $name;
                    if (is_link($path) || !relativeSafe($rel)) { $excluded++; continue; }
                    if (is_dir($path)) {
                        $realDirectory = realpath($path);
                        if ($realDirectory === false) { $excluded++; continue; }
                        foreach ($application as $own) if (inside($realDirectory, $own)) continue 2;
                        if ($depth >= $c['scan_depth']) { $excluded++; continue; }
                        $walk($path, $rel, $depth + 1); continue;
                    }
                    if (!is_file($path) || !transcriptName($c, $name)) continue;
                    if (!is_readable($path)) fail(503, 'SCAN_READ', 'A transcript in the archive is unreadable. The previous catalogue was retained.');
                    $stat = stat($path);
                    if ($stat === false) fail(503, 'SCAN_RACE', 'The archive changed during discovery. Refresh the library.');
                    if (count($sources) >= $c['max_sources']) fail(413, 'SOURCE_LIMIT', 'The archive exceeds the configured source count. The previous catalogue was retained.');
                    $id = identity($c, $rel); $title = $relative === '' ? preg_replace('/\.txt$/i', '', $name) : basename($relative);
                    if ($name !== '_chat.txt') $title .= ' · ' . preg_replace('/\.txt$/i', '', $name);
                    $sources[$id] = ['id' => $id, 'title' => $title, 'filename' => $name, 'relative' => $rel, 'size' => $stat['size'], 'modified' => $stat['mtime'], 'revision' => signature($stat)];
                }
            } finally { closedir($handle); }
        };
        $walk($c['archive_root'], '', 0);
        if ($excluded) $warnings[] = ($excluded === 1 ? '1 item was' : $excluded . ' items were') . ' skipped in the archive folder: symbolic links, names that cannot be opened safely, or folders nested more than ' . $c['scan_depth'] . ' levels deep.';
        uasort($sources, static fn(array $a, array $b): int => $b['modified'] <=> $a['modified'] ?: strcmp($a['title'], $b['title']) ?: strcmp($a['id'], $b['id']));
        $result = ['schema' => CATALOGUE_SCHEMA, 'configHash' => $configHash, 'created' => time(), 'sources' => $sources, 'warnings' => $warnings, 'revision' => hash('sha256', json_encode(array_map(static fn(array $s): array => [$s['id'], $s['revision']], $sources), JSON_THROW_ON_ERROR))];
        atomicJSON($path, $result); return $result;
    } finally { flock($lock, LOCK_UN); fclose($lock); }
}
/** A 64-character lower-case hexadecimal identifier from the query string, or 400. */
function queryID(string $name, ?string $actual = null): string {
    $value = $_GET[$actual ?? $name] ?? '';
    if (!is_string($value) || preg_match('/^[a-f0-9]{64}$/', $value) !== 1) fail(400, 'IDENTIFIER', 'A valid archive identifier is required.');
    return $value;
}
function getSource(array $c, string $id): array {
    $catalogue = catalogue($c);
    if (!isset($catalogue['sources'][$id])) fail(404, 'SOURCE', 'The source is no longer in this library. Refresh the catalogue.');
    $source = $catalogue['sources'][$id];
    $path = archivePath($c, $source['relative']);
    clearstatcache(true, $path); $stat = stat($path);
    if ($stat === false) fail(404, 'SOURCE', 'The source file is unavailable.');
    // Re-stat the selected source, even while the global catalogue is cached.
    $source['size'] = $stat['size']; $source['modified'] = $stat['mtime']; $source['revision'] = signature($stat);
    return $source;
}
/**
 * The attachment files beside one transcript, keyed by opaque identifier. Cached until the
 * folder or the transcript changes, or rescan_seconds pass.
 */
function inventory(array $c, array $source): array {
    $transcript = archivePath($c, $source['relative']); $directory = dirname($transcript);
    $parent = dirname($source['relative']); $parent = $parent === '.' ? '' : $parent;
    $path = $c['state_root'] . '/inventory-' . $source['id'] . '.json';
    $cached = readJSON($path);
    $revision = signature(stat($directory));
    if ($cached !== null && ($cached['revision'] ?? '') === $revision && ($cached['source'] ?? '') === $source['revision'] && time() - (int)($cached['created'] ?? 0) < $c['rescan_seconds']) return $cached['files'];
    $lock = lockFile($c['state_root'] . '/inventory-' . $source['id'] . '.lock');
    try {
        $files = []; $handle = opendir($directory);
        if ($handle === false) fail(503, 'FILES', 'The attachment directory is unavailable.');
        try {
            while (($name = readdir($handle)) !== false) {
                if (str_starts_with($name, '.') || transcriptName($c, $name)) continue;
                $relative = $parent === '' ? $name : $parent . '/' . $name;
                if (!relativeSafe($relative) || is_link($directory . '/' . $name) || !is_file($directory . '/' . $name)) continue;
                if (count($files) >= $c['max_files_per_source']) fail(413, 'FILES_LIMIT', 'This export exceeds the configured attachment count.');
                $file = archivePath($c, $relative); $stat = stat($file); $id = identity($c, $relative);
                $files[$id] = ['id' => $id, 'name' => $name, 'size' => $stat['size'], 'relative' => $relative];
            }
        } finally { closedir($handle); }
        atomicJSON($path, ['created' => time(), 'revision' => $revision, 'source' => $source['revision'], 'files' => $files]);return $files;
    } finally { flock($lock, LOCK_UN); fclose($lock); }
}
