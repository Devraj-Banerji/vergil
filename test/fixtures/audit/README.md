Saved `npm audit --json` answers, so the launch check's tests never go to the network.

- `npm-audit-vulns.json`: a real answer from npm 11.16.0 on 2026-11-17, with Vergil's own arguments
  (`--package-lock-only --omit=dev`), for a made-up lockfile listing only public packages: next 14.2.13,
  lodash 4.17.20, axios 0.21.1 (with follow-redirects 1.14.0), and vite 5.4.6 as a dev tool, which is left out.
  The owner approved this one run.
- `npm-audit-enolock.json`: npm's real answer for a folder with no lockfile (it fails before sending anything).
- `npm-audit-clean.json` and `npm-audit-offline.json`: written by hand in the same shape.
