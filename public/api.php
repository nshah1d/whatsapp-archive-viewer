<?php
declare(strict_types=1);
// The single public entry point of the private service. CHRONICLE_PUBLIC_ROOT marks the
// document root, which the configuration check keeps the archive and state out of. On split
// shared hosting, set CHRONICLE_BOOTSTRAP to the absolute path of server/bootstrap.php.
define('CHRONICLE_PUBLIC_ROOT', __DIR__);
$bootstrap = getenv('CHRONICLE_BOOTSTRAP') ?: dirname(__DIR__) . '/server/bootstrap.php';
if (!is_file($bootstrap)) {
    http_response_code(503);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo '{"code":"SETUP","error":"The private archive service has not been configured."}';
    exit;
}
require $bootstrap;
