# WhatsApp Archive Viewer Security

WhatsApp Archive Viewer is designed for one trusted operator or a deliberately shared read-only library behind access control. It does not provide per-user tenancy, per-conversation authorisation or an operating-system sandbox. The archive itself remains the authority, and application routes never modify transcript or attachment files.

---

## Threat Model

The security model protects private archive content from unauthenticated web access, unsafe path resolution, accidental inline execution, stale source reads, cross-site state changes and incomplete private-state writes. It also limits resource consumption from unusually large or hostile exports.

The trusted boundary includes the host administrator, the configured web-service account, the browser profile after successful authentication and the archive files selected locally by the reader. Anyone who can read the archive root, private state root, live browser profile or authenticated upstream web-server session can access data within that boundary.

The application does not defend against:

- a compromised host, browser, PHP runtime or administrator account;
- a malicious user already authorised to the shared library;
- operating-system access to archive or state files;
- traffic interception when a network deployment ignores HTTPS;
- denial of service within configured limits by an authorised reader;
- sensitive content copied into a browser export or downloaded attachment after release from the application boundary.

---

## Trust Boundaries

| Boundary | Control |
|:--|:--|
| Browser-selected local files | Browser File API grants only files selected in the picker |
| Public web surface | Preferred: only `public/` is exposed. Archive-root hosts must enforce login and deny every private path |
| Private service source | Preferred: outside the document root. Archive-root hosts deny `server/` directly |
| Source archives | Read-only directory outside `public/`, with direct Apache access denied |
| Writable service state | Separate private directory outside `public/`, writable only by the service account |
| Authenticated session | File-backed PHP session with idle and absolute expiry |
| Content export | Acknowledgement before browser or CLI content export |

`archives/.htaccess`, `server/.htaccess` and `var/.htaccess` contain `Require all denied`. These files are defence in depth for Apache. The document-root boundary remains mandatory.

A host whose site root is also the archive uses `deploy/site-root-index.php` as the root `index.php`. The script serves `public/index.html` with asset paths redirected beneath `public/` and applies content type, `no-cache`, `nosniff`, no-referrer, frame denial and the application CSP itself. This keeps the entry page under the same browser boundary without placing a stale copy of `index.html` beside private exports.

---

## Authentication

Two modes are supported (`server/auth.php`):

- `password` verifies a configured PHP password hash. The successful session is bound to the SHA-256 of that hash, so replacing it invalidates existing password sessions.
- `remote_user` trusts a non-empty `REMOTE_USER` set by the web server after its own authentication. The application never accepts an arbitrary request header as a substitute for that host configuration.

Sessions use cookies only, strict PHP session mode, no trans-sid, HttpOnly, SameSite Strict and the configured Secure flag. The cookie is scoped to the application path. Sessions expire after `idle_seconds` without use or `absolute_seconds` in total. Session files live under the private state root.

Password attempts are limited to ten per client address in a 15-minute window. Addresses are HMACed under `app_key`; arbitrary forwarded headers are ignored. The active table is capped at 5,000 entries and written atomically. A reverse proxy must establish the real `REMOTE_ADDR` through trusted configuration.

Password mode is a shared library, not separate user tenancy. Every authenticated password session can read every catalogued source.

---

## Request Protection

Login, logout and forced catalogue scan are POST operations. Each requires the current session token in `X-Chronicle-CSRF`; requests whose Fetch Metadata reports `cross-site` are rejected (`server/auth.php`, `requireCSRF()`). Other service actions allow GET or HEAD only.

Service responses use:

- `Cache-Control: private, no-store, max-age=0`;
- `X-Content-Type-Options: nosniff`;
- `Referrer-Policy: no-referrer`;
- `X-Frame-Options: DENY`;
- a `default-src 'none'` content security policy with sandbox and frame denial;
- `X-Robots-Tag` exclusion.

The public page limits scripts, workers, styles, images, media and connections to the same origin, with blob URLs for local previews. `public/.htaccess` applies equivalent headers and requires revalidation of application code. `robots.txt` discourages indexing but provides no access control.

---

## Configuration and Secrets

`server/config.php` is the only live configuration file and must never be committed. The repository ships `server/config.example.php` with empty secret fields. Configuration refuses service unless:

- `app_key` is exactly 64 hexadecimal characters;
- `auth_mode` is supported;
- password mode has a recognised password hash;
- archive and state roots resolve to real directories outside `public/`;
- the archive root is not the state root and does not sit inside it;
- archives are readable and state is writable;
- numeric limits are positive integers within supported ceilings.

The application key protects opaque identifiers, rate-limit address HMACs and session-name separation. It is not encryption for archives or state.

---

## Path and File Handling

`relativeSafe()` rejects empty paths, strings longer than 4,096 bytes, control characters, backslashes, absolute starts, invalid UTF-8, empty segments and `.` or `..` segments. `archivePath()` then rejects every symbolic-link component, resolves the final path and confirms that it is a readable regular file beneath `archive_root` (`server/bootstrap.php`).

Directory discovery skips hidden entries, symbolic links, unsafe names and over-depth folders. Exceeding `max_entries` or `max_sources` fails the whole scan with HTTP 413 before a new catalogue is committed, preserving the earlier cache. An unreadable directory or transcript fails the scan on the same retain-the-earlier-catalogue principle.

Transcript reads re-stat the selected source and can bind to the revision the browser selected. A changed revision returns HTTP 409. An opened file is checked against the validated path's device and inode before streaming. These controls reduce time-of-check/time-of-use drift; the archive directory must still be read-only to the web-service account.

---

## Media Delivery

Attachment names resolve only inside the transcript's own export folder. Server mode detects MIME type from file bytes with PHP Fileinfo. Only a fixed image, video and audio allowlist is served inline. Every other type, including HTML and SVG, is sent as `application/octet-stream` with attachment disposition (`server/files.php`, `streamMedia()`).

Media supports one validated RFC 9110 byte range. Multiple, malformed or unsatisfiable ranges return HTTP 416. A file larger than `max_media_bytes` is refused with HTTP 413 before streaming begins; accepted files stream in 64 KiB chunks. Response filenames carry a bounded ASCII fallback plus RFC 5987 UTF-8 encoding.

Local mode also examines leading bytes before choosing an inline media type. Object URLs are capped, owned by the interface surface that requested them and revoked when that surface closes (`public/js/adapters.js`).

---

## Parser Integrity and Resource Limits

Decoding is fatal UTF-8 or BOM-marked UTF-16. Invalid bytes, NUL content, impossible dates and ambiguous date order are refused or surfaced rather than guessed. Lines that cannot become normal records remain diagnostic groups with source ranges and raw content. Joined views preserve lineage and coalesce only occurrence-matched exact text records; attachment-bearing records never coalesce.

The shared core rejects a transcript over 128 MiB, a selected conversation over 256 MiB, more than one million source records, a message over 524,288 characters, more than 10,000 unresolved groups or a search over 512 characters. Server discovery and media delivery have separate configurable bounds. These limits contain memory and processing costs; they do not make hostile content safe outside the application's own rendering and export paths.

The interface creates DOM nodes rather than injecting message HTML. Search highlighting escapes terms before building a regular expression and inserts matches as text nodes (`public/js/ui/dom.js`).

---

## Private State

The state root contains catalogue and inventory caches, sessions, password-attempt counters and lock files. It contains no cached transcript or attachment body. Symbolic-link state paths are refused. Locks wait up to ten seconds and fail with `BUSY`. JSON state is encoded to a mode-0600 temporary file and atomically renamed, preventing readers from seeing a partial write (`server/bootstrap.php`).

The state root still reveals archive metadata, authentication state and operational timing. Treat it as private data, restrict it to the service account and administrator, and include it in the deployment's session and recovery policy.

---

## Browser State and Privacy

Optional local storage holds exact sender names, joined-view membership, source date choices, message identifiers and dates, reading positions, the last entry and theme. It contains no conversation text or media bytes. The state is namespaced by application path and archive mode. Clearing the device removes the entire application prefix, closes the current reader and attempts server logout.

Server mode sends archive content only between the configured host and the authenticated browser. Local mode reads selected files inside the browser. The runtime contains no analytics, telemetry, CDN assets or external scripts. The About links open public sites without a referrer.

---

## Export Risks

JSONL, CSV and table exports contain private message text, participant names and source lineage. The browser and CLI require an acknowledgement before content export. Existing destinations are never overwritten by the CLI. CSV and table outputs prefix formula-shaped text with an apostrophe; table manifests record which cells received the guard so `tools/warehouse.py` removes exactly one guarded apostrophe during verified import.

Once an export is written or downloaded, it leaves the archive reader's access controls. Store, transfer and delete it with the same care as the original WhatsApp archive.

---

## Deployment Requirements

- Use HTTPS for every network-accessible deployment and keep `secure_cookie` enabled.
- Prefer `public/` as the document root, with `server/config.php`, `server/`, archives and state outside it.
- Where the site root must also be the archive, copy `deploy/site-root-index.php` there as `index.php`, keep the application beneath `public/`, and require the host login on every path.
- In either layout, deny direct access to private configuration, service state and server source.
- Give the service account read-only archive access and narrowly scoped state write access.
- Configure upstream authentication correctly before using `remote_user`.
- Preserve the supplied header policy and disable directory indexes.
- Keep real exports, private configuration, state and generated content exports out of version control.
- Verify private paths, authentication, CSRF, catalogue, transcript and media routes after every deployment.

The full installation and acceptance procedure is in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## Reporting a Vulnerability

Report vulnerabilities through GitHub's private vulnerability reporting in the repository's Security tab. If that route is unavailable, use the contact route at [nauman.cc](https://www.nauman.cc). Do not open a public issue for an undisclosed vulnerability.

Include the affected file and function, the conditions required, the observed consequence and a minimal reproduction where safe. Keep credentials, live configuration and private data out of the report.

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

Licensed under the [MIT Licence](LICENSE).
