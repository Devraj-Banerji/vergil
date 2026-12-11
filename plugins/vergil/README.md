# Vergil

A Claude Code plugin that checks code for common security leaks each time Claude edits a file, using 13 fixed rules. An
edit that raises no warning prints nothing and uses no tokens.

The checker also runs without Claude Code, from any terminal or AI coding tool: see the main README.

## Commands

| Command | Description |
|---|---|
| `/vergil:check` | Full report: file, line, consequence and certainty of each finding |
| `/vergil:quiet <code>` | Stops warnings about one finding |
| `/vergil:launch` | Pre-launch review, using the user's own Claude account |

## Installation

Requires Claude Code 2.1.275 or later, and Node.js 22 or later.

```
/plugin marketplace add Devraj-Banerji/vergil
/plugin install vergil@vergil
```

Restart Claude Code afterwards.

## Privacy

The checks read local files, never execute the project's code and send nothing anywhere. With the user's consent,
`/vergil:launch` runs `npm audit`, which sends package names and versions to npm. Records are kept in a `.vergil`
folder in the project.

## Limitations

- In the final evaluation, Claude Sonnet reported every planted problem without a plugin. Vergil is a low-cost second
  check.
- Most "sure" findings on existing code were false (5 of 6 on 20 apps). After edits, it gave no false warnings.
- Remix `action` functions are not recognised.
- A clean result does not show that an application is safe.

## Status

Version 0.0.8 is complete, and no further development is planned. The full evaluation is in `docs/BENCHMARKS.md` in the
repository. Released under the MIT License.
