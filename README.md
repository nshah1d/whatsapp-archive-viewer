# WhatsApp Archive Viewer

![PHP](https://img.shields.io/badge/PHP-8.2+-777BB4?style=for-the-badge&logo=php&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-ES2022+-F7DF1E?style=for-the-badge&logo=javascript&logoColor=black)
![Zero Dependencies](https://img.shields.io/badge/Runtime_Dependencies-Zero-4FC08D?style=for-the-badge)
![Licence](https://img.shields.io/badge/Licence-MIT-0078D4?style=for-the-badge)

WhatsApp Archive Viewer turns exported WhatsApp transcripts and their sibling attachments into a private, searchable conversation reader. It opens folders directly from the browser or reads a server-side archive directory through an authenticated PHP service. Transcript and media source files remain read-only in both modes.

The parser keeps source locations, unresolved text and export-local wall times instead of guessing at ambiguous dates or inventing a time zone. Large conversations are processed in a module worker and shown through a bounded message window, while search, source inspection and exports still cover the complete retained history.

---

## What It Does

- Reads iOS bracketed and Android dash-style WhatsApp transcripts in UTF-8 or BOM-marked UTF-16.
- Opens local folders or text exports without sending them to a service.
- Connects to a private server library protected by a password session or trusted web-server identity.
- Requires a choice when a transcript's day and month order is ambiguous or internally contradictory.
- Keeps preamble text, invalid source groups and their line ranges available for inspection and export.
- Joins exports only when selected by the reader. Exact text records can coalesce across sources, while repeated records within one source and all attachment-bearing records stay distinct.
- Searches whole conversations with literal terms, quoted phrases and sender, date, media and record-type operators.
- Searches a library one export at a time and reports sources that could not be searched.
- Keeps at most 165 messages mounted while preserving navigation across conversations of up to one million source records.
- Browses images, video, audio and other files from their source export, with byte-checked media delivery in server mode.
- Stores optional reading preferences and message identifiers on the device, never conversation text.
- Exports a conversation as lineage-bearing JSONL or formula-guarded CSV. The command-line tool also produces verified table sets for SQLite import.
- Runs without runtime packages, third-party scripts, analytics, telemetry or bundled third-party assets.

---

## Architecture

The browser shell uses ES modules, a dedicated parser worker and a bounded reader. The same parsing, reconciliation, search and export modules run under Node for the command-line tool and tests. A small PHP service provides authenticated catalogue, transcript and media routes for a directory-backed library; a local adapter provides the same reader contract for browser-selected files.

Full architecture reference: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

---

## Requirements

| Use | Requirement |
|:--|:--|
| Local folder reader | A current browser with ES modules, module workers, the File API and object URLs |
| Private directory service | 64-bit PHP 8.2 or later, the Fileinfo extension and either the public-only or access-controlled archive-root web layout |
| Development and CLI | Node.js 22 or later |
| PHP, browser and performance gates | Playwright available through Node resolution or `CHRONICLE_BROWSER_TOOLS` |
| Host fixture and SQLite warehouse | Python 3 with the standard `sqlite3` module |

The application has zero runtime package dependencies and no build step. PHP is unnecessary when the browser opens local exports.

---

## Quick Start

1. Clone the repository.

   ```bash
   git clone https://github.com/nshah1d/whatsapp-archive-viewer.git
   cd whatsapp-archive-viewer
   ```

2. Start the loopback preview server.

   ```bash
   npm start
   ```

3. Open `http://127.0.0.1:4173/` and choose an extracted WhatsApp export folder. A folder can contain one or more `_chat.txt` or `WhatsApp Chat*.txt` transcripts and their sibling attachments.

   ```text
   WhatsApp Export/
   ├── _chat.txt
   ├── IMG-20260901-WA0001.jpg
   └── voice-note.opus
   ```

4. Open a conversation, then open Reader settings and enter the exact sender names used in the exports, one per line. Messages from those names appear on the reader's side. Matching is exact and case-sensitive, so add phone numbers or earlier names separately where they appear as different senders.

5. Run the dependency-free development gates.

   ```bash
   npm test
   npm run check
   ```

6. For the PHP, Chromium and performance gates, point `CHRONICLE_BROWSER_TOOLS` at an external tools directory containing `node_modules/playwright`. Set `CHRONICLE_CHROMIUM` only when a specific Chromium executable is required.

   ```bash
   CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:php
   CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:browser:gate
   CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:performance
   ```

The preview server returns HTTP 503 for PHP routes. Configure the private directory service for automatic server-side discovery through the [deployment](docs/DEPLOYMENT.md) and [configuration](docs/CONFIGURATION.md) references.

---

## Directory Layout

```text
whatsapp-archive-viewer/
├── public/                    # Browser application and public PHP entry points
│   ├── assets/                # Chronicle chat mark
│   ├── js/
│   │   ├── core/              # Parser, reconciliation, search, engine and exports
│   │   └── ui/                # DOM helpers, bounded reader and About section
│   ├── schema/                # JSON Schema for chronicle-archive/v1 lines
│   ├── api.php                # Main service entry point
│   ├── scan.php               # Compatibility entry point for catalogue operations
│   └── index.html             # WhatsApp Archive Viewer shell
├── server/                    # Private PHP service and configuration example
├── archives/                  # Default private archive root
├── var/                       # Default private writable state root
├── deploy/                    # Apache, Nginx and archive-root entry examples
│   └── site-root-index.php    # Root index.php when the site root is also the archive
├── docs/                      # Engineering, configuration and deployment references
├── sql/                       # SQLite schema and example questions
├── tests/                     # Node, PHP, browser and performance gates
├── tools/                     # CLI, checks, preview, benchmark and warehouse importer
├── package.json               # Node 22 commands, zero dependencies
├── SECURITY.md                # Threat model and reporting route
└── LICENSE                    # MIT Licence
```

---

## Search and Export

Search terms are literal and case-insensitive after Unicode NFC normalisation. Double quotes keep a phrase together. The following operators can be mixed with ordinary terms:

| Operator | Meaning |
|:--|:--|
| `from:name` | Exact sender after case normalisation |
| `after:YYYY-MM-DD` | Include this date and later dates |
| `before:YYYY-MM-DD` | Include this date and earlier dates |
| `has:media` | Attachment reference or omitted-media marker |
| `has:image`, `video`, `audio`, `file` | Attachment class |
| `has:link` | Message containing an HTTP or HTTPS link |
| `type:message`, `system` | Message or system record |

Browser exports support JSONL and CSV up to 64 MiB. JSONL uses `chronicle-archive/v1` and carries source lineage, requested and resolved date order, unresolved source groups and `time_zone: null`. CSV guards formula-shaped cells. The shared-core CLI supports larger exclusive-create exports in JSONL, CSV or verified table form.

---

## Configuration

The local reader needs no configuration. The private service loads `server/config.php`, layered over `server/config.example.php`, and validates authentication, paths, limits and the 64-hex-character application key before serving data. Reader names, positions, bookmarks, date choices, joined views and theme are device preferences.

Full configuration reference: [docs/CONFIGURATION.md](docs/CONFIGURATION.md)

---

## Deployment

Local use needs only the static files in `public/`. The preferred hosted layout sets `public/` as the document root and keeps the private service, archive and state outside it. A guarded archive-root layout is also supported through `deploy/site-root-index.php` when the host places the application and exports beneath one access-controlled site root. Both routes need a private configuration and HTTPS before network access.

Full deployment reference: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)

---

## Security

Source archives remain under the operator's control. Local mode reads browser-selected files directly. Server mode uses file-backed sessions, CSRF protection on state-changing requests, path and symbolic-link rejection, opaque identifiers, bounded discovery, revision-aware transcript reads and byte-detected media delivery. The application makes no third-party runtime requests.

Full security reference: [SECURITY.md](SECURITY.md)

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
