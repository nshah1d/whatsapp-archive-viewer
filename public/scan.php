<?php
declare(strict_types=1);
// The catalogue under its own address. It runs through api.php, so the same session and
// authentication checks apply.
$_GET['action'] = 'catalogue';
require __DIR__ . '/api.php';
