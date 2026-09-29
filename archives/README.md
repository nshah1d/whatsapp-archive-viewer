# Private Archive Root

This directory is the default `archive_root` in `server/config.example.php`. Place extracted WhatsApp export folders here, or point `archive_root` at another read-only directory outside the public document root. Each export folder can contain `_chat.txt` or `WhatsApp Chat*.txt` and its sibling attachments. ZIP files must be extracted before discovery.

The service scans recursively to `scan_depth` and skips hidden entries, symbolic links, unsafe names and its own application directories. Exceeding `max_entries` or `max_sources` fails the whole scan with HTTP 413 and retains the earlier catalogue. The supplied `.htaccess` denies direct Apache access as defence in depth. The preferred deployment exposes only `public/`; an archive-root host instead protects every path with its host login and keeps the PHP service account read-only towards the exports.

Personal exports never belong in version control.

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
