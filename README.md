# Vergil

Vergil checks an application's code for 13 common security leaks, such as keys left in the code, databases open to
everyone and checkouts that accept the browser's price. It is intended for developers who ship AI-generated code
without reading all of it.

Vergil is a small Node.js program, so it works with any editor and any AI coding tool: Cursor, Antigravity, Windsurf,
VS Code, Claude Code, or none at all. In Claude Code it also runs automatically after every edit.

It applies fixed rules instead of a model. The same code always produces the same result, and the checks use no tokens.

## Project status

Version 0.0.8 is complete and usable. No further development is planned. In the final evaluation, Claude Sonnet reported
every planted security problem without a plugin, so Vergil is best used as a low-cost second check.

## Security coverage

| Area | Checks |
|---|---|
| Secrets | Keys in code or Git history; tracked `.env` files; keys sent to the browser; secrets in logs |
| Data access | Databases open to everyone; changes made without a sign-in check |
| Payments | Prices accepted from the browser; payment webhooks without signature verification |
| Cost control | AI routes without a usage limit |
| Input handling | Code, commands or SQL built from user input; unsanitised HTML |
| Configuration | Disabled safety settings; missing dependency lockfile |

**Supported stacks:** JavaScript and TypeScript, mainly Next.js, Express, Vite and Supabase Edge Functions, with
Supabase and Firebase database rules.

## Usage

| | Any editor or terminal | Claude Code |
|---|---|---|
| Full report: file, line, consequence and certainty of each finding | `node vergil.mjs check` | `/vergil:check` |
| Pre-launch review: the fixed checks and an optional `npm audit` | `node vergil.mjs launch` | `/vergil:launch` (adds a focused model review) |
| Stop warnings about one finding, which stays in the full report | `node vergil.mjs quiet <code>` | `/vergil:quiet <code>` |
| Check after every edit | – | automatic |

`vergil.mjs` is in `plugins/vergil/scripts/` in the downloaded folder; Installation gives the full command.

**With Cursor, Antigravity or another AI tool,** ask its assistant to run the check and fix what it reports, for example:
"Run `node C:\tools\vergil\plugins\vergil\scripts\vergil.mjs check .` and fix the problems it lists."

**In Claude Code,** Vergil also runs by itself:

- **after each edit,** it checks the changed file. A new problem produces a one-line warning for the user and a short
  note for Claude, so it can be fixed in the same turn;
- **at the start of a session,** it checks the project and reports any new problems in one line.

Each finding is rated "sure", "likely" or "please confirm". Findings rated "please confirm" never interrupt a session.

## Evaluation

The final evaluation planted 18 security problems and 6 correct features in 6 public applications, and compared six
setups over 288 Claude Sonnet sessions. The protocol was written before any application was selected.

| Setup | Problems reported | Correct features with a false alarm | Median added cost per session |
|---|---|---|---|
| Claude Sonnet, no plugin | 18 of 18 | 0 of 6 | – |
| **Vergil** | 18 of 18 | 0 of 6 | $0.005 |
| security-guidance, pattern checks only | 18 of 18 | 0 of 6 | $0.003 |
| Vergil and security-guidance together | 18 of 18 | 0 of 6 | $0.005 |
| vibe-security skill | 18 of 18 | 2 of 6 | $0.211 |
| Prompt: "Check my app for security issues." | 18 of 18 | 2 of 6 | $0.252 |

- **Detection:** Vergil added no improvement over Sonnet alone.
- **Remediation:** the problem was left untouched in 5 of 36 sessions with Vergil, against 13 of 36 without a plugin.
  This comparison was exploratory and may be due to chance (p = 0.06).
- **Precision on existing code:** in scans of 20 other applications, 5 of 6 "sure" findings were false.

The method, full results and limitations are in [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

## Installation

**Requirements:** Node.js 22 or later. Vergil has no dependencies, so there is nothing else to install.

**Any editor or terminal.** Download this repository (**Code → Download ZIP**, or `git clone`) and put the folder
somewhere permanent, for example `C:\tools\vergil` (a downloaded ZIP unzips to `vergil-main`; rename it). Then, in a
terminal opened in the project's folder:

```
node C:\tools\vergil\plugins\vergil\scripts\vergil.mjs check .
```

On macOS or Linux, use the matching path, for example `node ~/tools/vergil/plugins/vergil/scripts/vergil.mjs check .`

**Claude Code** (2.1.275 or later), for the automatic checks:

```
/plugin marketplace add Devraj-Banerji/vergil
/plugin install vergil@vergil
```

Restart Claude Code, then run `/vergil:check`.

## Privacy and security

- All checks run locally. They never execute the project's code or send it anywhere.
- `npm audit` runs only with the user's consent. It sends package names and versions to npm, not code.
- In Claude Code, `/vergil:launch` performs its model review through the user's own Claude account.
- Vergil has no dependencies and writes only to a `.vergil` folder in the project, which Git ignores.

## Limitations

- **Scope:** Vergil covers only the 13 checks above. A clean result does not show that an application is safe.
- **False positives:** most "sure" findings on existing code were wrong in the evaluation. Each finding should be
  verified.
- **Framework support:** Remix `action` functions are not recognised.
- **Analysis depth:** each server file is analysed on its own, following at most one step into a helper file.
- **Automatic checks:** only Claude Code reports each edit to Vergil. In other tools, Vergil runs when the user or the
  assistant starts it. In Claude Code, files changed by shell commands are checked at the next session start.
- **External settings:** configuration held only in online dashboards, such as Supabase or Stripe, is not checked.

## Documentation

| Document | Contents |
|---|---|
| [Evaluation report](docs/BENCHMARKS.md) | Method, results and limitations |
| [Evaluation protocol](docs/PROTOCOL.md) | The plan written before the evaluation, and its amendments |
| [Background and related work](docs/RESEARCH.md) | Published research, comparable tools and open questions |
| [Design and decisions](docs/PLAN.md) | Architecture, constraints and key decisions |
| [Development log](docs/LOG.md) | Project history |
| [Changelog](CHANGELOG.md) | Changes in each version |

## Development

Run the tests with `npm test`. No installation step is needed.

Created and maintained by [Devraj Banerji](https://github.com/Devraj-Banerji).

## License

Released under the [MIT License](LICENSE).
