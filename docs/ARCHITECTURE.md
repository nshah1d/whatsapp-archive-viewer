# WhatsApp Archive Viewer Architecture

WhatsApp Archive Viewer separates source custody, parsing and presentation. A local adapter reads browser-selected files. A server adapter reads an authenticated private directory through PHP. Both feed the same worker and shared core, so transcript interpretation, reconciliation, search and export behave identically across archive modes.

---

## Component Map

```mermaid
flowchart LR
    local["LocalAdapter<br/>browser-selected files"] --> app["app.js<br/>interface coordinator"]
    php["PHP service<br/>catalogue and guarded files"] --> server["ServerAdapter"] --> app
    app --> client["WorkerClient"] --> worker["module worker"]
    worker --> parser["parser.js"]
    worker --> engine["ArchiveEngine"]
    engine --> reconcile["reconcile.js"]
    engine --> search["search.js"]
    worker --> export["export.js"]
    app --> reader["bounded Reader"]
    core["shared core"] --> cli["chronicle.mjs CLI"]
    parser --> core
    reconcile --> core
    search --> core
    export --> core
```

| Boundary | Files | Responsibility |
|:--|:--|:--|
| Public shell | `public/index.html`, `public/style.css`, `public/js/app.js` | Library connection, conversation selection, dialogs, drawers and user actions |
| Adapters | `public/js/adapters.js` | Local File API or authenticated HTTP access behind one contract |
| Worker bridge | `public/js/client.js`, `public/js/worker.js` | Isolated parsing, paging, search and streamed browser export |
| Shared core | `public/js/core/` | Strict decoding, parsing, reconciliation, search, metrics and export formats |
| Bounded interface | `public/js/ui/` | DOM construction, About section and message-window lifecycle |
| Private service | `public/api.php`, `public/scan.php`, `server/` | Configuration, authentication, discovery, inventories and file delivery |
| Offline tools | `tools/`, `sql/` | Inspection, export, benchmark, fixture creation and verified SQLite loading |

---

## Archive Access Modes

### Local files

`LocalAdapter.init()` receives a browser `FileList`. Folder selection uses each file's `webkitRelativePath`; text-file selection treats every selected text file as a transcript. Relative paths reject absolute starts, dot segments, backslashes, control characters and duplicates. Discovery accepts `_chat.txt` and `WhatsApp Chat*.txt`; when a selection contains one text file and no conventional name, that file becomes the transcript. Every other regular file in the same folder becomes that source's attachment inventory.

The adapter keeps `File` objects only for the current page lifetime. Attachment previews use object URLs, capped at 200 live URLs and revoked by owner when a window, dialog or adapter closes (`public/js/adapters.js`, `LocalAdapter`). No local source is written.

### Directory-backed service

`ServerAdapter` calls `public/api.php` with an `action` query. `public/scan.php` is a catalogue compatibility entry point: it always sets `action=catalogue`, so GET and HEAD work while POST receives HTTP 405. A forced rescan uses POST `public/api.php?action=scan`. `api.php` defines the public root and loads `server/bootstrap.php`, or the absolute path supplied through `CHRONICLE_BOOTSTRAP` on split shared hosting. A missing bootstrap returns a bounded 503 setup response.

The service provides:

| Action | Method | Authentication | Result |
|:--|:--|:--|:--|
| `status` | GET | Session optional | Version, authentication state, CSRF token and mode |
| `login` | POST | CSRF, password mode | Authenticated session |
| `logout` | POST | CSRF | Session destroyed |
| `catalogue` | GET | Required | Cached archive sources and warnings |
| `scan` | POST | Required, CSRF | Forced catalogue rebuild |
| `source` | GET | Required | One source and its attachment inventory |
| `transcript` | GET or HEAD | Required | Revision-aware transcript stream |
| `media` | GET or HEAD | Required | Byte-detected attachment stream or download |

The global catalogue returns opaque HMAC identifiers and public metadata only. Archive-relative paths stay server-side (`server/bootstrap.php`, `identity()` and `sourcePublic()`).

---

## Source Discovery and Freshness

`server/catalogue.php` walks the configured archive recursively. Hidden entries are ignored. Symbolic links, unsafe relative names and directories beyond `scan_depth` are skipped and counted in one warning. The public root, server directory and state root are recognised as application directories and skipped when the archive root contains the installation.

The catalogue cache is valid for `rescan_seconds` and is keyed by catalogue schema, roots, key, transcript names, Android-name detection and scan depth. A rebuild runs under an exclusive lock. Failure leaves the earlier cache untouched. Each source revision hashes device, inode, size, modification time and change time. `getSource()` re-stats a selected transcript even while the global catalogue is cached.

Attachment inventories are cached separately against the directory signature, transcript revision and rescan age. The browser supplies the selected transcript revision when reading it; a mismatch returns HTTP 409 rather than silently opening a changed file (`server/files.php`, `streamTranscript()`).

---

## Transcript Parsing

`public/js/core/parser.js` is the authority for browser and CLI parsing.

### Decoding

`decodeBytes()` accepts UTF-8, UTF-16LE with a byte-order mark and UTF-16BE with a byte-order mark. Decoding is fatal. Invalid bytes and NUL characters stop the import, preventing replacement characters or binary data from entering message text. One source is limited to 128 MiB.

### Header forms

Two header grammars are supported:

- iOS-style bracketed date and time, followed by the payload;
- Android-style date and time, a hyphen and the payload.

Arabic-Indic and Persian header numerals are normalised for interpretation. Payload text stays unchanged. The first valid header fixes the source form. A line resembling the other platform's header inside an open message therefore remains message text instead of cutting the record.

### Date order and time

Automatic date-order resolution uses evidence within the source. A first date component above 12 proves DMY; a second component above 12 proves MDY; a four-digit first component supports YMD. Conflicting evidence or dates that remain ambiguous stop the import and require DMY or MDY selection. The selected order is stored per source and travels into exports.

WhatsApp text exports carry no time zone. `wallTime` is recorded as `YYYY-MM-DDTHH:MM:SS` without an offset. A UTC millisecond representation is used only as a stable arithmetic ordering of the export-local wall time. Documentation and exports keep `time_zone` null.

### Records and diagnostics

A valid header starts a record. Continuation lines extend it verbatim. A sender exists only where the payload contains `: ` or ends in `:` after a non-empty name; other payloads are system records. Attachment names come from `<attached: name>` and `(file attached)` forms. Media-omitted markers are kept independently.

Only text before the first valid record can become a diagnostic group: ordinary text becomes `PREAMBLE`, a date-shaped line that does not match the source form becomes `UNRECOGNISED_HEADER`, and a matched header with an impossible timestamp becomes `INVALID_TIMESTAMP`. Each group keeps line and text offsets. Once a record is open, every line that is not another valid header remains message text, including an invalid header-shaped line. Up to 10,000 diagnostic groups can be retained, while ordinary source summaries show at most 200 samples.

---

## Reconciliation and Lineage

`public/js/core/reconcile.js` sorts selected sources by opaque source id before combining them. Without merge, every source record is retained. Joined views set `merge: true` only after the reader selects at least two exports.

Merge identity is occurrence-aware. The first exact record in one source can coalesce with the first exact record in another source, the second with the second, and so on. Equality requires wall time, precision, sender, kind and text. Attachment-bearing and omitted-media records never coalesce because a repeated filename or marker does not prove file identity. Each retained record carries every contributing source origin. Final ordering uses wall time, source id and original source ordinal, which makes input permutations reproducible.

The resulting `ArchiveEngine` resolves attachment names only inside each origin's export. Identical filenames in two folders remain distinct files. Missing references are counted instead of redirected to another export.

---

## Worker Lifecycle and Failure Containment

One `WorkerClient` owns one module worker. Request ids pair messages with promises. Loading reads transcript streams, enforces 128 MiB per source, 256 MiB per conversation and one million source records, then constructs the next engine before exposing it. `app.js` keeps the current conversation visible until the replacement worker has loaded successfully.

Each asynchronous interface flow records a generation number. Results from a superseded selection, search, preview or connection are dropped. A worker error or a request that runs longer than 120 seconds terminates the worker and rejects every pending request (`public/js/client.js`). Page restore from the browser back-forward cache reloads the application because workers and object URLs no longer belong to that page lifecycle.

---

## Search, Paging and Rendering

`compileQuery()` treats ordinary input as literal NFC-normalised text. Quoted phrases remain one term. Operators set exact sender, inclusive date range, attachment/link class or record kind. Every term must occur in sender or message text. Search returns indices over the whole conversation and pages at up to 100 results per request.

The interface reader mounts at most 165 message records and grows in 55-record steps. Moving past the window removes the far edge while an anchor record and pixel offset hold the reading position. The position slider, date jump, Home and End address the complete conversation. Previews cap displayed message text at 16,000 characters and expose a full-detail route; full records remain in the worker (`public/js/ui/reader.js`, `ArchiveEngine.preview()` and `detail()`).

Library search opens one source at a time in a temporary worker. Failures are reported per source, total matches are counted, and at most 500 preview results are retained. This route avoids holding an entire multi-conversation library in memory (`public/js/app.js`, `globalSearch()`).

---

## Device State

`public/js/state.js` namespaces local storage by application path and archive mode. State is schema-checked and bounded when loaded. Preferences can hold:

- exact sender names used to place the reader's own messages on the right;
- reading positions keyed by joined view or source;
- up to 2,000 saved-message identifiers and dates;
- date-order choices per source;
- up to 100 joined views, each capped at 10,000 source ids;
- the most recent entry and whether preferences should be remembered;
- the dark or light theme.

Conversation text and media bytes are never stored in browser state. Clearing the device state also closes workers, revokes object URLs and attempts server logout.

`setTheme()` keeps the browser frame aligned with the interface by changing the `theme-color` meta value to `#111b21` for dark mode and `#ffffff` for light mode (`public/js/state.js`).

The Details panel uses reader language rather than parser jargon. It calls parsed items entries, describes unresolved groups as passages not read as messages, names the passage kind, states whether dates were detected from the export or chosen, and reports source-order reversals as messages timed earlier than the one before (`public/js/app.js`, `sourcesPanel()`).

---

## Media Handling

The shared core classifies media by extension for filtering. Delivery applies a stronger boundary. In local mode, `mediaMime()` examines up to 64 leading bytes and recognises a fixed set of image, video and audio formats. In server mode, PHP Fileinfo detects the MIME type from the file. Only the allowlisted image, video and audio types are served inline; every other type is forced to `application/octet-stream` download. HTML and SVG from an export therefore cannot execute on the application origin (`public/js/adapters.js`, `server/files.php`).

Server media supports one validated RFC 9110 byte range for playback. File handles are checked against the validated inode and device before streaming. A file over `max_media_bytes` is refused with HTTP 413 before its body streams; accepted files are read in 64 KiB chunks.

---

## Export and Warehouse Flow

Browser JSONL and CSV exports stream from the worker in bounded chunks. JSONL uses `chronicle-archive/v1`: one manifest, source records with diagnostics, unresolved raw groups and message records with complete origin lineage. CSV contains the message table and JSON origins. Formula-shaped text is prefixed with an apostrophe following OWASP CSV injection guidance. Browser output is capped at 64 MiB.

`tools/chronicle.mjs` reuses the same core for `catalogue`, `inspect` and `export`. Outputs are exclusive-create: a temporary mode-0600 file is linked into place, so an existing destination is never replaced and partial output never appears under the requested name. Table export writes sources, messages, origins and unresolved CSV files plus a SHA-256 manifest under `chronicle-tables/v1`.

`tools/warehouse.py` checks the manifest schema, file sizes, checksums, columns and formula-guard flags before loading a new private SQLite database. It verifies counts, foreign keys, message origins, per-source quality and database integrity, then links the temporary database into place. `sql/schema.sql` provides the tables, indexes and descriptive views; `sql/questions.sql` contains sample read-only questions.

---

## Limits

| Boundary | Limit | Source |
|:--|--:|:--|
| Transcript bytes | 128 MiB | `LIMITS.sourceBytes` |
| Selected conversation bytes | 256 MiB | `LIMITS.conversationBytes` |
| Source records | 1,000,000 | `LIMITS.records` |
| Message characters | 524,288 | `LIMITS.messageCharacters` |
| Diagnostic groups | 10,000 | `LIMITS.diagnosticGroups` |
| Diagnostic samples in public source metadata | 200 | `LIMITS.diagnosticSamples` |
| Query characters | 512 | `LIMITS.queryCharacters` |
| Records in one page response | 180 | `LIMITS.pageRecords` |
| Browser export | 64 MiB | `LIMITS.exportBytes` |
| Attachment inventory for selected sources | 100,000 | `ArchiveEngine` and `app.js` |
| Distinct participant names | 20,000 | `ArchiveEngine.calculateMetrics()` |
| Local selected files | 100,000 | `LocalAdapter.init()` |
| Live local preview URLs | 200 | `LocalAdapter.assetURL()` |

The directory service has independently configurable discovery, transcript and media limits described in [CONFIGURATION.md](CONFIGURATION.md).

---

## Verification

| Command | Coverage |
|:--|:--|
| `npm test` | Parser, reconciliation, state, CLI, worker bridge and core behaviour |
| `npm run check` | Syntax, JSON, public-path, dependency, interface-copy and schema invariants |
| `CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:php` | Real PHP service, authentication, discovery, path and streaming behaviour |
| `CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:browser:gate` | Chromium interface and lifecycle acceptance |
| `CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:performance` | 500,000-message parser, search and browser budget gate |
| `npm run benchmark` | Reproducible synthetic size report with environment and memory figures |

Tests prove implementation behaviour; the shipped source remains the authority for capabilities.

The three browser-backed gates load Playwright from ordinary Node resolution or `CHRONICLE_BROWSER_TOOLS`; `CHRONICLE_CHROMIUM` can select a specific executable. Playwright and Chromium are test infrastructure and are absent from the shipped dependency set.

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
