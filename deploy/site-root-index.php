<?php
declare(strict_types=1);
/*
 * Entry page for a site whose root is also the archive, with the application in public/ and
 * server/ inside it. Copy this file to the site root as index.php. It sends public/index.html
 * with its asset paths pointed at public/, under the same headers public/.htaccess gives the
 * files inside public/, so the entry page carries the same framing, content-type and caching
 * rules as the rest of the application.
 */
$page = is_file(__DIR__ . '/public/index.html') ? file_get_contents(__DIR__ . '/public/index.html') : false;
if ($page === false) {
    http_response_code(503);
    header('Content-Type: text/plain; charset=utf-8');
    header('Cache-Control: no-store');
    echo 'The viewer is not installed in public/.';
    exit;
}
$page = str_replace(
    ['href="assets/', 'href="style.css"', 'src="js/app.js"'],
    ['href="public/assets/', 'href="public/style.css"', 'src="public/js/app.js"'],
    $page
);
header('Content-Type: text/html; charset=utf-8');
header('Cache-Control: no-cache');
header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: no-referrer');
header('X-Frame-Options: DENY');
header("Content-Security-Policy: default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'HEAD') echo $page;
