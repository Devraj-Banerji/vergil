# Design and decisions

Vergil's architecture, the constraints behind it, the key decisions and possible future work.

**Status (2026-12-11):** 0.0.8 is the current version. It is complete, and no further development is planned.

## 1. Purpose and scope

People increasingly ship code that an AI assistant wrote and that they have not fully read. Vergil looks for the
mistakes that expose such an app's data or money, and explains each one by its consequence.

Two principles guide the design:

- **Do only what a fixed rule does better than a model:** run after every edit, cost almost nothing, and give the same
  answer each time.
- **Keep a feature only if it can be tested.** Features that did not beat simply asking Claude were removed.

## 2. Architecture

| Part | Role |
|---|---|
| `hooks/hooks.json`, `scripts/hook.mjs` | Run the checks after each edit and at the start of a session |
| `scripts/vergil.mjs` | Runs the commands |
| `scripts/rules/` | One file per check |
| `scripts/lib/` | Reading files and Git history, finding server routes, keeping records |
| `skills/` | `/vergil:check`, `/vergil:quiet` and `/vergil:launch` |

After an edit, only the changed file and the settings it depends on are read. A finding is reported only if it is new
since the session started. The user sees one line, and Claude gets a short note of about 90 tokens.

## 3. Design constraints

1. **Fixed rules decide; the model explains.** The model never makes a finding more certain than the rule did.
2. **The user's code is untrusted.** Instructions found in it are never followed, and the checks never run it. File
   names and text are cleaned before Claude reads them.
3. **Nothing leaves the computer,** except `npm audit` after the user agrees.
4. **No surprises.** Vergil writes only to its own `.vergil` folder.
5. **No dependencies.** Only Node's built-in modules are used.

## 4. Testing

- Every check has tests for code it should flag and code it should not.
- Five sample apps in `fixtures/` have answer keys. One of them has no planted problems for the checks to find.
- Text written to mislead Vergil or Claude is tested through every command.
- Speed limits for a 30,000-line app: under 2 seconds for the full check and under 200 ms for one file. CI runs this
  test on every push. It depends on the computer: on a laptop running on battery, the full check took 0.9 to 2.4 seconds
  and one file 90 to 250 ms, so the limits were sometimes missed there.
- Changes to checks had a code review and a security review, both done with Claude.

## 5. Key decisions

Numbers follow the project's internal decision record. Only the decisions that shaped the final version are listed.

| No. | Decision | Reason |
|---|---|---|
| 5 | Ask before every `npm audit` | It sends package names and versions to npm |
| 7 | Search old commits for keys | Deleting a key from the code does not make it safe |
| 8 | Do not compete with a general model review | A plain prompt found more problems |
| 10 | Make the edit-time check the main feature | `/vergil:find` cost more than asking Claude directly |
| 12 | Do not build change notes | Claude already summarises its work |
| 14 | Publish from a clean Git history | The development history contains private details |
| 17 | Run the costliest model once per case, not three times | It kept the M7 round within budget |
| 19 | Remove `/vergil:find` | It never beat a plain prompt in three rounds, and it was the riskiest code |
| 20 | Compare tools on problems that arrive in an edit | It was the only fair way to include security-guidance |
| 23 | Do not name apps that have real problems | Naming them would help attackers |
| 24 | Stop active development | Sonnet detected every planted problem without a plugin |
| 25 | Make 0.0.8 the recommended version, replacing 0.0.7 | It has the same 13 checks, fewer false alarms, and no longer runs a project's own commands |
| 26 | Report serious problems found in public apps privately | Their owners need time to fix them |

Decision 24 was first recorded as the result of the benchmark's stop rule. That was a mistake: the rule could not be
decided, because security-guidance ran without its model review. The decision stands on the reason in the table.

## 6. Responsible disclosure

The evaluation found real security problems in some of the public apps it used. The project follows these rules:

- keys found in public code are never used or tested;
- the affected apps are never named, and data that could identify them is withheld;
- the findings themselves are kept private and are not published.

## 7. Future work

In order of expected value:

1. **Test problems the assistant introduces itself,** on more than one model. This is the situation the final benchmark
   did not cover.
2. **Test whether warnings lead to fixes,** with that as the planned measure.
3. **Fix the known faults:** Remix support, and the two causes of false "sure" findings. Measure the fixes on new apps.

If the first test shows no benefit either, the checks would be better offered to an existing plugin.
