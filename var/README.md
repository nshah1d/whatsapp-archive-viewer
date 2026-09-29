# Private Service State

This directory is the default `state_root` in `server/config.example.php` and the only application directory that PHP needs to write. It holds the catalogue cache, attachment inventories, file-backed sessions, password-attempt counters and lock files. Transcript and attachment bodies are never cached here.

Keep the state root outside the public document root and separate from the archive root. Restrict it to the service account and its administrator. The service creates private files with mode `0600`, creates the session directory with mode `0700`, rejects symbolic-link state paths and commits JSON state through a temporary file and atomic rename. The supplied `.htaccess` is defence in depth for Apache, not a replacement for the document-root boundary.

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
