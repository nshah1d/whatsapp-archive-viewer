# WhatsApp Archive Viewer Configuration

Local-folder mode needs no application configuration. Directory-backed mode loads `server/config.php`, which returns a PHP array layered over `server/config.example.php`. The private file must stay outside the public document root and outside version control.

---

## Creating the Private Configuration

```bash
cp server/config.example.php server/config.php
php -r 'echo bin2hex(random_bytes(32)), PHP_EOL;'
php -r 'echo password_hash("replace-this-password", PASSWORD_DEFAULT), PHP_EOL;'
```

Place the 64-character hexadecimal key in `app_key`. Place the password hash in `password_hash` when `auth_mode` is `password`. Use a strong passphrase and supply it to the command through an appropriate local secret-handling route rather than shell history on a shared machine.

`server/bootstrap.php`, `config()`, refuses service with HTTP 503 when the file is missing, is a symbolic link, does not return an array, carries an invalid key or authentication mode, points at unavailable or unsafe directories, lacks required permissions, or exceeds the supported limit ceilings.

---

## Service Settings

| Setting | Type | Default | Valid range or values | Effect and reason |
|:--|:--|:--|:--|:--|
| `archive_root` | path string | `archives/` at repository root | Existing readable directory outside `public/`; cannot equal or sit inside `state_root` | Root searched for transcripts and sibling attachments |
| `state_root` | path string | `var/` at repository root | Existing writable directory outside `public/` | Private caches, locks, sessions and rate-limit state |
| `auth_mode` | string | `password` | `password`, `remote_user` | Chooses application password sessions or trusted web-server identity |
| `password_hash` | string | empty | Hash recognised by `password_verify()` in password mode | Keeps the clear password out of configuration |
| `app_key` | string | empty | Exactly 64 hexadecimal characters | Keys opaque archive ids, client-address HMACs and the session name |
| `secure_cookie` | boolean | `true` | `true`, or `false` only for local HTTP testing | Adds the Secure flag to the session cookie |
| `idle_seconds` | integer | `3600` | At least 1 | Ends an authenticated session after one hour without a request by default |
| `absolute_seconds` | integer | `43200` | At least 1 | Ends a session after twelve hours in total by default |
| `rescan_seconds` | integer | `30` | At least 1 | Reuse period for catalogue and attachment inventories |
| `scan_depth` | integer | `8` | 1 to 32 | Maximum recursive archive depth |
| `max_entries` | integer | `100000` | 1 to 1,000,000 | Maximum filesystem entries visited during discovery |
| `max_sources` | integer | `10000` | 1 to 100,000 | Maximum transcript sources in the catalogue |
| `max_files_per_source` | integer | `20000` | 1 to 100,000 | Maximum sibling attachments for one transcript |
| `max_transcript_bytes` | integer | `134217728` | At least 1 | Maximum transcript delivered by PHP; the browser still enforces its independent 128 MiB core limit |
| `max_media_bytes` | integer | `1073741824` | At least 1 | Maximum attachment delivered by PHP, 1 GiB by default |
| `transcript_names` | array of strings | `['_chat.txt']` | Names compared case-insensitively | Additional exact transcript filenames |
| `detect_android_names` | boolean | `true` | `true`, `false` | Enables `WhatsApp Chat*.txt` discovery |

Every numeric limit listed in the validation loop must be a PHP integer. Values such as numeric strings fail closed (`server/bootstrap.php`, `config()`).

### Bootstrap path

`public/api.php` normally loads `../server/bootstrap.php`. A split shared-hosting layout can set the `CHRONICLE_BOOTSTRAP` environment variable to the absolute path of `server/bootstrap.php`. The entry point returns HTTP 503 with a bounded JSON error when that file is absent. This environment value selects code location only; it never replaces `server/config.php` or weakens the public-root checks.

---

## Authentication Modes

### Password mode

`auth_mode => 'password'` requires a valid password hash. Successful login regenerates the PHP session id and binds the session to the SHA-256 of the configured hash. Replacing the password hash therefore signs every existing password session out (`server/auth.php`, `authenticated()`).

Ten attempts are allowed per client address in a fixed window that starts with the first attempt and clears 900 seconds later. The address comes from `REMOTE_ADDR`, is stored only as an HMAC under `app_key`, and never trusts arbitrary forwarding headers. The active rate table is capped at 5,000 entries. A reverse proxy must restore the real client address through trusted host configuration.

### Web-server identity

`auth_mode => 'remote_user'` accepts a non-empty `REMOTE_USER` set after web-server authentication. The application login endpoint is disabled in this mode. Application logout clears the PHP session but cannot end the upstream web-server login, and the interface reports that distinction.

The Nginx example shows where to pass `REMOTE_USER` after trusted authentication. The Apache example leaves authentication to the surrounding HTTPS virtual host.

---

## Session and Request Settings

Sessions are stored beneath `state_root/sessions`, not in the system PHP session directory. The directory is mode `0700`; files are managed by PHP. The cookie name is derived from `app_key`, is HttpOnly and SameSite Strict, and is scoped to the application path. `secure_cookie` is true by default.

Login, logout and forced scan are state-changing POST operations. They require the current session token in `X-Chronicle-CSRF`; a request whose Fetch Metadata says `cross-site` is refused. Catalogue, source, transcript and media reads use GET or HEAD after authentication (`server/bootstrap.php`, `server/auth.php`).

---

## Archive Layout

The directory service accepts extracted exports such as:

```text
/srv/whatsapp-archive/
├── Family Group/
│   ├── _chat.txt
│   ├── IMG-20260901-WA0001.jpg
│   └── voice-note.opus
└── Project Chat/
    ├── WhatsApp Chat with Project Chat.txt
    └── agenda.pdf
```

Transcript titles come from the containing folder. A non-`_chat.txt` transcript name is appended to distinguish several transcripts in one folder. Hidden entries are ignored. Archives remain read-only to the service account; only `state_root` needs write permission.

---

## Reader Preferences

`public/js/state.js` stores preferences in local storage under `chronicle.v1:<application-path>:<mode>`. Local and server archives therefore keep separate state. Values are validated and bounded on every load.

| Preference | Default | Limit | Behaviour |
|:--|:--|:--|:--|
| `remember` | `true` | Boolean | Enables persistence of reader preferences |
| `names` | empty | 50 names, 200 characters each | Exact case-sensitive sender names displayed as the reader's own |
| `lastEntry` | empty | 512 characters | Most recent source or joined view |
| `positions` | empty object | 2,000 entries | Record id and index for each reading position |
| `bookmarks` | empty array | 2,000 entries | Entry id, record id, index and date only |
| `dateOrders` | empty object | 10,000 entries | `dmy` or `mdy` choice for ambiguous sources |
| `groups` | empty array | 100 joined views; 10,000 source ids each | Reader-selected multi-export conversations |
| theme | `dark` | `dark`, `light` | Interface colour scheme, stored separately |

Turning off Remember writes only `{ remember: false }` for that archive mode. Clearing the device removes every key under the application prefix and closes the active archive. Conversation text and attachment bytes are absent from this state.

---

## Core Processing Limits

The shared limits in `public/js/core/limits.js` are rejection boundaries rather than truncation targets.

| Constant | Value | Behaviour |
|:--|--:|:--|
| `sourceBytes` | 128 MiB | Maximum transcript bytes |
| `conversationBytes` | 256 MiB | Maximum selected conversation bytes |
| `records` | 1,000,000 | Maximum source records before reconciliation |
| `messageCharacters` | 524,288 | Maximum message text |
| `diagnosticGroups` | 10,000 | Maximum unresolved source groups |
| `diagnosticSamples` | 200 | Maximum diagnostics in public source metadata |
| `queryCharacters` | 512 | Maximum search input |
| `pageRecords` | 180 | Maximum records in one worker page |
| `exportBytes` | 64 MiB | Maximum browser-created export |

`public/js/ui/reader.js` uses a 55-record extension step and a 165-record mounted window. These are implementation constants, not deployment settings.

---

## Command-Line Tool

`tools/chronicle.mjs` uses the shared core and has no configuration file.

```bash
node tools/chronicle.mjs catalogue --root /private/exports
node tools/chronicle.mjs inspect --root /private/exports --date-order dmy
node tools/chronicle.mjs export \
  --input first/_chat.txt \
  --input later/_chat.txt \
  --merge \
  --date-order dmy \
  --format jsonl \
  --output conversation.jsonl \
  --acknowledge-content
```

| Option | Values | Default | Purpose |
|:--|:--|:--|:--|
| command | `catalogue`, `inspect`, `export` | Required | Operation |
| `--root` | Directory | None | Discover transcripts recursively |
| `--input` | Transcript path, repeatable | None | Add an exact source |
| `--date-order` | `auto`, `dmy`, `mdy`, `ymd` | `auto` | Date interpretation |
| `--merge` | Flag | Off | Enable occurrence-exact reconciliation |
| `--format` | `jsonl`, `csv`, `tables` | `jsonl` | Export shape |
| `--output` | New file or directory | None | Exclusive-create destination |
| `--acknowledge-content` | Flag | Off | Required before a content export |

Existing output paths are never replaced. The table format writes a directory and is intended for `tools/warehouse.py`.

---

## Static Preview

`npm start` runs `tools/preview.mjs` on `127.0.0.1` and port `4173`, or the numeric `PORT` environment variable. It serves allowlisted static types from `public/` with production-style response headers. Requests for PHP routes return HTTP 503 by design. The preview is for local folder mode, interface work and browser tests, never a substitute for the private directory service.

---

## Test Tool Environment

The repository declares no dependencies. `npm test` and `npm run check` use Node's built-in facilities. The PHP, browser and performance gates additionally load Playwright through ordinary Node resolution or from `<CHRONICLE_BROWSER_TOOLS>/node_modules/playwright`. `CHRONICLE_CHROMIUM` can name a specific Chromium executable; otherwise Playwright selects its configured browser.

```bash
CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:php
CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:browser:gate
CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:performance
```

Keep this external test runtime outside the shipped repository. It is development infrastructure, not an application dependency.

---

<div align="center">
<br>

**_Architected by Nauman Shahid_**

<br>

[![Portfolio](https://img.shields.io/badge/Portfolio-nauman.cc-000000?style=for-the-badge&logo=googlechrome&logoColor=white)](https://www.nauman.cc)
[![GitHub](https://img.shields.io/badge/GitHub-nshah1d-181717?style=for-the-badge&logo=github&logoColor=white)](https://github.com/nshah1d)
[![LinkedIn](https://img.shields.io/badge/LinkedIn-Connect-0A66C2?style=for-the-badge&logo=linkedin&logoColor=white)](https://www.linkedin.com/in/nshah1d/)

</div>
<br>

Licensed under the [MIT Licence](../LICENSE).
