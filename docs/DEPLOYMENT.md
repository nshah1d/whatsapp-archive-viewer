# WhatsApp Archive Viewer Deployment

WhatsApp Archive Viewer has a static loopback route and two hosted layouts. The preferred PHP layout exposes only `public/` and keeps the private service, archive and state outside the document root. The archive-root layout supports hosts where one access-controlled site root must also hold the exports: application assets remain beneath `public/`, the root entry comes from `deploy/site-root-index.php`, and private paths need host-level denial.

---

## Deployment Layout

```text
/srv/chronicle/
├── public/                 # Web document root
│   ├── assets/
│   ├── js/
│   ├── schema/
│   ├── .htaccess
│   ├── api.php
│   ├── scan.php
│   ├── index.html
│   ├── robots.txt
│   └── style.css
├── server/                 # Private PHP source
│   ├── .htaccess
│   ├── auth.php
│   ├── bootstrap.php
│   ├── catalogue.php
│   ├── config.example.php
│   ├── config.php          # Private deployment file, never committed
│   └── files.php
├── archives/               # Read-only WhatsApp exports
└── var/                    # Writable private service state
```

The archive root may be elsewhere. It can also contain the application, as on a host whose site root holds exports. `CHRONICLE_PUBLIC_ROOT` still identifies the `public/` application directory for configuration checks, and catalogue discovery recognises and skips the application directories (`public/api.php`, `server/catalogue.php`).

When the host must serve the archive root itself, copy `deploy/site-root-index.php` into that root as `index.php`. It reads `public/index.html`, rewrites the icon, stylesheet and module paths beneath `public/`, sends the same CSP, framing, content-type, referrer and `no-cache` headers as the public application, supports HEAD without a response body, and returns 503 when `public/index.html` is absent. The old pattern of copying `public/index.html` into the root is obsolete.

---

## Local Folder Reader

Node.js 22 or later can serve the static application on loopback:

```bash
npm start
```

Open `http://127.0.0.1:4173/` and select an extracted export folder. This route needs no PHP, configuration, password or archive directory. The preview server binds only to loopback, serves allowlisted files from `public/`, rejects hidden and escaping paths, and returns HTTP 503 for PHP routes (`tools/preview.mjs`).

Do not open `public/index.html` directly from `file://`; ES modules and workers need an HTTP origin in common browser configurations.

---

## Private PHP Service

### 1. Place the files

Clone or copy the repository to a private application directory. Configure the web server's document root as `/srv/chronicle/public`, adjusted for the installation path. Do not expose the repository root.

### 2. Create the private directories

```bash
install -d -m 0750 /srv/chronicle/archives
install -d -m 0700 /srv/chronicle/var
```

The web-service account needs read and traversal permission on the archive root and read-write permission on the state root. It needs no write permission on archives, `public/` or `server/`.

### 3. Create `server/config.php`

```bash
cp /srv/chronicle/server/config.example.php /srv/chronicle/server/config.php
chmod 0600 /srv/chronicle/server/config.php
php -r 'echo bin2hex(random_bytes(32)), PHP_EOL;'
php -r 'echo password_hash("replace-this-password", PASSWORD_DEFAULT), PHP_EOL;'
```

Set absolute `archive_root` and `state_root` paths, the generated `app_key`, the password hash and deployment limits. Keep `secure_cookie => true` on HTTPS. Configuration details and the `remote_user` alternative are in [CONFIGURATION.md](CONFIGURATION.md).

### 4. Configure the web server

`deploy/apache.example.conf` and `deploy/nginx.example.conf` are starting points, not drop-in HTTPS configurations. Each binds to loopback and requires the surrounding deployment to provide the public listener, TLS and authentication policy.

When shared hosting separates the public and private trees, set `CHRONICLE_BOOTSTRAP` for the PHP process to the absolute private path of `server/bootstrap.php`. Leave it unset when `server/` sits beside `public/` in the repository layout.

Apache must:

- use `public/` as `DocumentRoot`;
- disable indexes;
- allow the shipped public `.htaccess` header rules when `.htaccess` is used;
- deny `server/`, `archives/` and `var/` if broader aliases or parent access could reach them;
- route PHP through the host's supported module or PHP-FPM handler.

Nginx must:

- use `public/` as `root`;
- disable indexes and deny dotfiles;
- serve ordinary public files directly;
- send only `/api.php` and `/scan.php` to PHP-FPM;
- return 404 for every other PHP path;
- set `REMOTE_USER` only after trusted web-server authentication when that mode is selected.

### 5. Add exports

Extract each WhatsApp export under the configured archive root. Keep the transcript and attachments in the same folder.

```text
/srv/chronicle/archives/
└── Conversation Name/
    ├── _chat.txt
    ├── image.jpg
    └── voice-note.opus
```

ZIP files are not opened by the application. Hidden entries and symbolic links are excluded.

---

## Security Headers

`public/.htaccess` supplies the Apache public-surface headers:

- `X-Content-Type-Options: nosniff`;
- `Referrer-Policy: no-referrer`;
- `X-Frame-Options: DENY`;
- a content security policy limited to the same origin and browser-created blob URLs;
- `Cache-Control: no-cache` for HTML, JavaScript, CSS, SVG and JSON so application code is revalidated on every load.

The Nginx example sets the first three headers and should carry the same CSP and revalidation policy in the final host configuration. `public/index.html` also contains the CSP as a meta policy. Service responses apply a stricter `default-src 'none'` policy, private no-store caching and robot exclusion in `server/bootstrap.php`.

`robots.txt` asks crawlers to stay out. It is not access control.

---

## Apache Site-Root Alternative

Some shared hosts cannot set `public/` as the document root. A safe alternative needs explicit host rules that recreate the same boundary:

- expose only the contents intended from `public/`;
- route `api.php` and `scan.php` to the PHP entry points;
- deny `server/`, `archives/`, `var/`, tools, tests, SQL, repository metadata and documentation;
- retain the deny `.htaccess` files in `server/`, `archives/` and `var/`;
- prevent directory indexes and direct transcript or media access.

The supplied Apache virtual-host example uses the preferred separated document root. For the archive-root layout, `deploy/site-root-index.php` is the root `index.php`; no copied `index.html` belongs beside it. Any site-root adaptation must be proved against the same deny, header and streaming conditions before real archives are added.

---

## Verification

Run the source gates before deploying:

```bash
npm test
npm run check
CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:php
CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:browser:gate
CHRONICLE_BROWSER_TOOLS=/path/to/browser-tools npm run test:performance
```

The last three commands require an external Playwright installation at the named tools root. `CHRONICLE_CHROMIUM` can select a specific Chromium executable.

Then verify the installed service:

1. Open the site over HTTPS and confirm that an unauthenticated session cannot retrieve the catalogue, transcript or media routes.
2. Sign in through the configured mode and confirm that the catalogue lists only intended exports.
3. Open a conversation, search a known term, inspect its source and preview one known attachment.
4. Force a scan and confirm that the CSRF-protected request succeeds only inside the authenticated page.
5. Request a known private path such as `/server/config.php`, `/archives/` and `/var/`; each must remain unreachable.
6. Confirm that direct HTML or SVG placed in an archive downloads rather than executes inline.
7. Inspect response headers on the page, JavaScript, API and media routes.
8. Confirm that `server/config.php` is absent from version control and that real archive files are absent from the commit.

`tools/make-host-fixture.py` can create 120 fictional exports in a new directory for host acceptance without touching real archives:

```bash
python3 tools/make-host-fixture.py /private/path/chronicle-host-fixture
```

Point a temporary configuration at that directory, complete the acceptance checks, then remove the fixture through the host's normal data-custody procedure.

---

## Updating an Installation

1. Back up `server/config.php` and the private state required by the deployment's recovery policy. Archive source files remain the authority and should already have their own backup.
2. Stage the new repository tree away from the live document root.
3. Run every source gate against the staged tree.
4. Preserve the live `server/config.php`; do not replace it with `config.example.php`.
5. Replace the shipped application files in `public/`, `server/`, `deploy/`, `sql/` and `tools/` as required by the release. If `deploy/site-root-index.php` changed in an archive-root layout, copy it to the live root as `index.php`.
6. Retain the existing archive and state roots. Do not copy repository placeholder directories over live data.
7. Reload PHP-FPM or the host service only when the host requires it.
8. Repeat the installed verification, including authentication, catalogue, transcript, media and private-path checks.

Application JavaScript and CSS are sent with revalidation, reducing the chance that an old parsing module survives an update. Server catalogue caches include a schema and configuration hash; changing the catalogue schema or relevant discovery configuration invalidates the cache.

---

## Rollback

Rollback replaces application source with the last accepted version while preserving the private configuration, archives and state. If the new version changed state semantics, restore the matching private state backup or remove only reproducible catalogue and inventory caches after confirming sessions and rate-limit custody. Never solve an application rollback by replacing or rewriting the source archives.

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
