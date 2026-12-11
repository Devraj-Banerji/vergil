# Changelog

Measured results are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## 0.0.8 (2026-12-11)

The recommended version. No further development is planned.

**Removed**
- `/vergil:find`, and with it all code that ran a project's own install, build or tests. It never beat a plain prompt.

**Fixed**
- Raw HTML (check 10): shadcn's chart colours and fixed multi-line templates are no longer flagged. When HTML is built
  over several lines, every part must now be cleaned.
- Secrets in code (check 1): a sentence that quotes a private key's header is no longer taken for a key.

**Changed**
- Reports list what Vergil cannot check under "Limitations".

**Known issues**
- Most "sure" findings on existing code are false (5 of 6 on 20 apps).
- Remix `action` functions are not recognised as server code.

## 0.0.7 (2026-12-08)

**Fixed**
- Fewer false "sure" findings on large apps: more test-file names, test settings files and harmless log lines are
  recognised.

**Changed**
- `/vergil:find` asks what looks wrong when nothing points to a cause.

## 0.0.6 (2026-11-28)

**Security**
- A project can no longer silence a warning in advance, make the safety net time out, or imitate Vergil's output.
- Every key on a line is masked.
- npm is restricted to the project folder.

**Added**
- Support for Koa and Hono requests, AI calls inside tRPC procedures, and payment webhooks from other providers.

**Fixed**
- Far fewer false findings in test, example and translation files.
- Files that were skipped silently are now checked or reported.

## 0.0.5 (2026-11-18)

**Added**
- Vite's "hidden" source maps are reported as "please confirm".

**Fixed**
- Hand-written rate limiters and more placeholder values are recognised.

## 0.0.4 (2026-11-17)

**Added**
- `/vergil:launch`, a review before going live.
- Support for Supabase Edge Functions and AI services called with `fetch`.

**Fixed**
- Fewer false findings for tips, rate limiters, admin-only routes and hand-checked webhook signatures.

## 0.0.3 (2026-11-17)

**Added**
- `/vergil:find`, for locating a bug in unfamiliar code (removed in 0.0.8).

**Security**
- Commands are allowed to run only Vergil's own script.

## 0.0.2 (2026-11-15)

**Added**
- The safety net: checks after every edit and at the start of a session.
- `/vergil:quiet`.

## 0.0.1 (2026-11-12)

**Added**
- `/vergil:check`, with 13 checks and five sample apps.
