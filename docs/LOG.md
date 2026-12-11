# Development log

A summary of Vergil's development between 12 November and 11 December 2026, most recent first.

## Documentation (12 December)

- Documented use outside Claude Code: the checker runs from any terminal, editor or AI coding tool; the automatic
  check after each edit remains specific to Claude Code.

## Version 0.0.8 and project conclusion (11 December)

- Released 0.0.8 without `/vergil:find`, and condensed the documentation.
- Corrected two statements in the first version of the benchmark report:
  - it said the stop rule had been met, but the protocol had already recorded that the rule could not be decided;
  - it said problems stayed in the code equally often in every setup, but it had counted partly closed and untouched
    problems together.

## M9: final evaluation (9–10 December)

- Committed the protocol, then chose 30 public apps with a fixed search and a seeded order.
- Removed `/vergil:find`, and fixed two causes of false alarms using only the 10 tuning apps.
- Ran 288 sessions comparing six setups. Sonnet detected every planted problem without a plugin.
- The pilot found two faults in the test setup: security-guidance's model review could not run, and the author's
  personal Claude instructions were being loaded. The first was recorded as a limitation, and the second was fixed.

## M8: second evaluation on large applications, 0.0.7 (28 November – 8 December)

- Cut "sure" findings on five new apps from 26 to 17. Twelve of the 17 were still false.
- With a description of the bug, a plain prompt fixed more than `/vergil:find` (11 of 13, against 8, on Sonnet).

## M7: security audit and first evaluation on large applications, 0.0.6 (23–28 November)

- A security audit of Vergil itself found and closed several holes. For example, a project could pre-silence a warning
  or make the check time out.
- On five large public apps, no setup found the hidden bugs without a description (0 to 2 of 29).
- 18 of 20 distinct "sure" findings on unmodified apps were false.

## M4–M6: server functions, launch review and release preparation, 0.0.4–0.0.5 (17–18 November)

- Added support for Supabase Edge Functions, after a test showed the checks missed them.
- Added `/vergil:launch`. On the five sample apps it found as much as a plain prompt, at a slightly lower cost.
- Prepared the files for publication.

## M3: locating bugs in unfamiliar code, 0.0.3 (15–17 November)

- Built `/vergil:find` and compared it with "Find and fix the bug." It was about as accurate and cost more, so the
  safety net became the main feature.

## M0–M2: core checks and edit-time warnings, 0.0.1–0.0.2 (12–15 November)

- Built the 13 checks, five sample apps with answer keys, and the hook that runs after each edit.
- In the first sessions, Claude fixed an open database table in the same turn with Vergil. Without it, the table stayed
  open.

## Lessons learned

- **Compare with the model alone.** Several features looked useful until they were measured against simply asking
  Claude.
- **False alarms are the hardest part of a fixed-rule checker.** Each round on new apps revealed kinds that earlier
  rounds had not.
- **Write the protocol first, then check the report against it.** The most serious reporting error was caught by
  rereading the protocol.
