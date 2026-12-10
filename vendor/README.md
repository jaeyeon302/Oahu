# Third-party code kept in this repository

Code that receives the user's file bytes is served from this site, not from a CDN, so a changed
CDN response cannot read or alter exported data.

| Folder | Package | Version | Licence | Source file |
|---|---|---|---|---|
| `fflate-0.8.4/` | [fflate](https://github.com/101arrowz/fflate) (ZIP for Save ▸ Data) | 0.8.4 | MIT (`fflate-0.8.4/LICENSE`) | `esm/browser.js` of the npm package, unchanged |

`fflate-0.8.4/browser.js` is byte-for-byte the file at
https://cdn.jsdelivr.net/npm/fflate@0.8.4/esm/browser.js (95,397 bytes,
`sha384-XOvrd+4xgnzGScOMY/2MTuT/Pf2qfXBiQiq/zUnZ4EiSCVwc9PwP0m4B6gohEWvU`). It has no imports of
its own. To check it: `openssl dgst -sha384 -binary vendor/fflate-0.8.4/browser.js | openssl base64 -A`.
To update it, download the new version's `esm/browser.js` and `LICENSE` into a new folder named
after the version, change the import in `js/export-dialog.js` (`writeZip`) and this table.
