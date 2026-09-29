#!/usr/bin/env python3
"""Load Chronicle's explicit table export into a new, private SQLite database.

No packages are required. Source files are read-only. The output is published
only after schema, checksum, foreign-key and count checks all succeed.
"""
from __future__ import annotations
import argparse
import csv
import hashlib
import json
import os
import sqlite3
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TABLES = {
    'sources': ['source_id', 'title', 'filename', 'sha256', 'byte_count', 'encoding', 'requested_date_order', 'resolved_date_order', 'line_count', 'record_count', 'unresolved_count'],
    'messages': ['message_id', 'wall_time', 'time_precision', 'kind', 'sender', 'message_text', 'attachment_names_json', 'media_omitted'],
    'origins': ['message_id', 'source_id', 'start_line', 'end_line'],
    'unresolved': ['source_id', 'code', 'start_line', 'end_line', 'raw_text'],
}
GUARDS = {'sources': ['title', 'filename'], 'messages': ['sender', 'message_text'], 'origins': [], 'unresolved': ['raw_text']}
MAX_BYTES = 1024 * 1024 * 1024

def fingerprint(path: Path) -> str:
    """Return the SHA-256 of a regular, non-link file of at most 1 GiB."""
    if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BYTES:
        raise ValueError(f'Invalid or oversized input: {path.name}')
    h = hashlib.sha256()
    with path.open('rb') as handle:
        for chunk in iter(lambda: handle.read(65536), b''):
            h.update(chunk)
    return h.hexdigest()

def build(source: Path, destination: Path) -> dict:
    """Load a table export into a new SQLite database and return its row counts.

    Every table must match its manifest checksum and expected columns, and each formula
    guard is removed only where its flag column says it was added. The database is built
    under a temporary name and linked to ``destination`` only after the foreign-key,
    lineage, count and integrity checks pass.

    Raises:
        FileExistsError: ``destination`` already exists.
        ValueError: the export fails any check.
    """
    if destination.exists() or destination.is_symlink():
        raise FileExistsError('The output already exists. Choose a new path.')
    manifest_path = source / 'manifest.json'
    if manifest_path.is_symlink() or manifest_path.stat().st_size > 1024 * 1024:
        raise ValueError('Invalid table manifest.')
    manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    if manifest.get('schema') != 'chronicle-tables/v1' or manifest.get('timeZone', 'missing') is not None:
        raise ValueError('Unsupported schema or time semantics.')
    for table in TABLES:
        name = table + '.csv'
        if fingerprint(source / name) != manifest.get('sha256', {}).get(name):
            raise ValueError(f'Checksum mismatch: {name}')
    fd, temp_name = tempfile.mkstemp(prefix='.chronicle-', suffix='.sqlite.tmp', dir=destination.parent)
    os.close(fd)
    temporary = Path(temp_name)
    db = None
    try:
        db = sqlite3.connect(temporary)
        db.execute('PRAGMA foreign_keys=ON')
        db.executescript((ROOT / 'sql/schema.sql').read_text())
        csv.field_size_limit(16 * 1024 * 1024)
        with db:
            for table, columns in TABLES.items():
                expected = columns + [column + '_guarded' for column in GUARDS[table]]
                sql = f"INSERT INTO {table} ({','.join(columns)}) VALUES ({','.join('?' for _ in columns)})"
                with (source / (table + '.csv')).open(encoding='utf-8', newline='') as handle:
                    rows = csv.DictReader(handle)
                    if rows.fieldnames != expected:
                        raise ValueError(f'Unexpected columns: {table}')
                    for row in rows:
                        if None in row or any(value is None for value in row.values()):
                            raise ValueError(f'Malformed row: {table}')
                        for column in GUARDS[table]:
                            guard = row[column + '_guarded']
                            if guard not in ('0', '1'):
                                raise ValueError('Invalid formula-guard flag.')
                            if guard == '1':
                                if not row[column].startswith("'"):
                                    raise ValueError('Missing formula guard.')
                                row[column] = row[column][1:]
                        db.execute(sql, [row[column] for column in columns])
            checks = {
                'sources': db.execute('SELECT count(*) FROM sources').fetchone()[0],
                'records': db.execute('SELECT count(*) FROM messages').fetchone()[0],
                'origins': db.execute('SELECT count(*) FROM origins').fetchone()[0],
            }
            if checks != manifest.get('counts'):
                raise ValueError('Manifest counts do not match the tables.')
            if db.execute('PRAGMA foreign_key_check').fetchall():
                raise ValueError('Broken source lineage.')
            if db.execute('SELECT count(*) FROM messages m WHERE NOT EXISTS (SELECT 1 FROM origins o WHERE o.message_id=m.message_id)').fetchone()[0]:
                raise ValueError('A message has no origin.')
            if db.execute('SELECT count(*) FROM source_quality WHERE record_count<>origin_count OR unresolved_count<>unresolved_groups').fetchone()[0]:
                raise ValueError('Per-source record or unresolved counts do not match.')
            db.execute('INSERT INTO metadata VALUES (?,?)', ('manifest', json.dumps(manifest)))
        if db.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise ValueError('SQLite integrity check failed.')
        db.close()
        db = None
        # link() refuses an existing destination, including a concurrent creator.
        os.link(temporary, destination)
        return checks
    finally:
        if db is not None:
            db.close()
        temporary.unlink(missing_ok=True)

def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tables', type=Path)
    parser.add_argument('database', type=Path)
    args = parser.parse_args()
    try:
        print(json.dumps(build(args.tables.resolve(), args.database.absolute()), sort_keys=True))
    except (OSError, ValueError, csv.Error, sqlite3.Error, KeyError) as error:
        parser.exit(1, f'Warehouse import refused: {error}\n')

if __name__ == '__main__':
    main()
