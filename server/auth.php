<?php
declare(strict_types=1);
namespace Chronicle;

/**
 * Starts the file-backed session in the state directory. The cookie is HttpOnly,
 * SameSite=Strict and scoped to the application's path; a session ends after idle_seconds
 * without use or absolute_seconds in total.
 */
function startSession(array $c): void {
    $sessions = $c['state_root'] . '/sessions';
    privateFile($sessions);
    if (!is_dir($sessions) && !mkdir($sessions, 0700)) fail(503, 'SESSION', 'The private session directory could not be created.');
    chmod($sessions, 0700);
    ini_set('session.use_strict_mode', '1');
    ini_set('session.use_only_cookies', '1');
    ini_set('session.use_trans_sid', '0');
    ini_set('session.gc_maxlifetime', (string)$c['absolute_seconds']);
    session_save_path($sessions);
    session_name('chronicle_' . substr(hash('sha256', $c['app_key']), 0, 12));
    $scope = str_replace('\\', '/', dirname($_SERVER['SCRIPT_NAME'] ?? '/api.php'));
    $scope = $scope === '/' || $scope === '.' ? '/' : rtrim($scope, '/') . '/';
    session_set_cookie_params(['lifetime' => 0, 'path' => $scope, 'secure' => (bool)$c['secure_cookie'], 'httponly' => true, 'samesite' => 'Strict']);
    if (!session_start()) fail(503, 'SESSION', 'A private session could not be opened.');
    $now = time();
    if (isset($_SESSION['authenticated']) && ($now - (int)($_SESSION['last_seen'] ?? 0) > $c['idle_seconds'] || $now - (int)($_SESSION['started'] ?? 0) > $c['absolute_seconds'])) {
        $_SESSION = [];
        session_regenerate_id(true);
    }
    if (!isset($_SESSION['csrf'])) $_SESSION['csrf'] = bin2hex(random_bytes(32));
    if (isset($_SESSION['authenticated'])) $_SESSION['last_seen'] = $now;
}
/**
 * In remote_user mode the web server's own login is trusted. A password session is bound to
 * the current password hash, so replacing the hash signs every session out.
 */
function authenticated(array $c): bool {
    if ($c['auth_mode'] === 'remote_user') return isset($_SERVER['REMOTE_USER']) && is_string($_SERVER['REMOTE_USER']) && $_SERVER['REMOTE_USER'] !== '';
    return ($_SESSION['authenticated'] ?? false) === true && hash_equals(hash('sha256', $c['password_hash']), (string)($_SESSION['auth_revision'] ?? ''));
}
/**
 * Guards a state-changing request: the session token must arrive in X-Chronicle-CSRF, and
 * Fetch Metadata (https://www.w3.org/TR/fetch-metadata/) must not report a cross-site request.
 */
function requireCSRF(): void {
    $token = $_SERVER['HTTP_X_CHRONICLE_CSRF'] ?? '';
    if (!is_string($token) || !hash_equals((string)$_SESSION['csrf'], $token)) fail(403, 'CSRF', 'The request token is missing or expired. Reload the reader.');
    if (($_SERVER['HTTP_SEC_FETCH_SITE'] ?? '') === 'cross-site') fail(403, 'ORIGIN', 'Cross-site changes are not accepted.');
}
/**
 * Allows ten password attempts per client address in a 15-minute window. Addresses are
 * stored only as HMACs keyed by the application key, and the table is capped at 5,000 entries.
 */
function rateAttempt(array $c): void {
    $path = $c['state_root'] . '/auth-limits.json';
    $lock = lockFile($c['state_root'] . '/auth-limits.lock');
    try {
        $now = time(); $entries = readJSON($path, 2097152) ?? [];
        foreach ($entries as $key => $entry) if (!is_array($entry) || $now - (int)($entry['start'] ?? 0) >= 900) unset($entries[$key]);
        // REMOTE_ADDR is supplied by the web server. Arbitrary forwarded headers
        // are never trusted. A reverse proxy must restore it through host config.
        $key = hash_hmac('sha256', (string)($_SERVER['REMOTE_ADDR'] ?? 'unknown'), hex2bin($c['app_key']));
        if (count($entries) >= 5000 && !isset($entries[$key])) fail(429, 'RATE_LIMIT', 'The login service is busy. Try again later.');
        $entry = $entries[$key] ?? ['start' => $now, 'count' => 0];
        if ($entry['count'] >= 10) { header('Retry-After: 900'); fail(429, 'RATE_LIMIT', 'Too many sign-in attempts. Try again in 15 minutes.'); }
        $entry['count']++; $entries[$key] = $entry; atomicJSON($path, $entries);
    } finally { flock($lock, LOCK_UN); fclose($lock); }
}
function login(array $c): never {
    if ($c['auth_mode'] !== 'password') fail(403, 'EXTERNAL_AUTH', 'Sign in through the configured web-server authentication service.');
    rateAttempt($c);
    if ((int)($_SERVER['CONTENT_LENGTH'] ?? 0) > 4096) fail(413, 'INPUT', 'The sign-in request is too large.');
    $raw = file_get_contents('php://input', false, null, 0, 4097);
    if ($raw === false || strlen($raw) > 4096) fail(413, 'INPUT', 'The sign-in request is too large.');
    try { $data = json_decode($raw, true, 8, JSON_THROW_ON_ERROR); }
    catch (\JsonException) { fail(400, 'INPUT', 'The sign-in request is invalid.'); }
    $password = is_array($data) ? ($data['password'] ?? null) : null;
    if (!is_string($password) || strlen($password) > 1024 || str_contains($password, "\0")) fail(400, 'INPUT', 'The password value is invalid.');
    // bcrypt reads only the first 72 bytes, so a longer password would be accepted by its prefix.
    if (password_get_info($c['password_hash'])['algoName'] === 'bcrypt' && strlen($password) > 72) fail(400, 'PASSWORD_LENGTH', 'This bcrypt configuration supports passwords up to 72 bytes.');
    if (!password_verify($password, $c['password_hash'])) { usleep(200000); fail(401, 'AUTH', 'The library password is incorrect.'); }
    session_regenerate_id(true);
    $_SESSION = ['authenticated' => true, 'auth_revision' => hash('sha256', $c['password_hash']), 'started' => time(), 'last_seen' => time(), 'csrf' => bin2hex(random_bytes(32))];
    respond(['authenticated' => true, 'csrf' => $_SESSION['csrf']]);
}
/** Ends the service session. In remote_user mode the web server's own login stays active, and the response says so. */
function logout(array $c): never {
    $_SESSION = [];
    $params = session_get_cookie_params();
    setcookie(session_name(), '', ['expires' => time() - 3600, 'path' => $params['path'], 'secure' => $params['secure'], 'httponly' => true, 'samesite' => 'Strict']);
    session_destroy();
    respond(['authenticated' => false, 'externalAuthenticationRemains' => $c['auth_mode'] === 'remote_user']);
}
