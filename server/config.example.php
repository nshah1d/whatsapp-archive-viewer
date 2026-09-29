<?php
declare(strict_types=1);
/** Copy to config.php outside the public web directory. Never commit that copy. */
return [
    'archive_root' => dirname(__DIR__) . '/archives',
    'state_root' => dirname(__DIR__) . '/var',
    // password mode is a shared, read-only library. It is not per-user tenancy.
    // remote_user mode requires the web server to set REMOTE_USER after login.
    'auth_mode' => 'password',
    'password_hash' => '',
    'app_key' => '', // 64 hexadecimal characters from random_bytes(32).
    'secure_cookie' => true, // Set false only for explicitly local HTTP testing.
    // Sessions end after idle_seconds without a request, or absolute_seconds in total.
    'idle_seconds' => 3600,
    'absolute_seconds' => 43200,
    'rescan_seconds' => 30, // How long a catalogue or attachment inventory is reused before a new walk.
    'scan_depth' => 8,
    'max_entries' => 100000,
    'max_sources' => 10000,
    'max_files_per_source' => 20000,
    'max_transcript_bytes' => 134217728,
    'max_media_bytes' => 1073741824,
    'transcript_names' => ['_chat.txt'],
    'detect_android_names' => true,
];
