# Evaluation of a rule-based security check for AI-assisted coding

Final evaluation of Vergil 0.0.8 (round M9), conducted on 9 and 10 December 2026.

## Summary

**Question:** does a rule-based check add value when the AI assistant already reviews the code?

Vergil re-checks every file Claude Code edits, using 13 fixed rules for common leaks in AI-built apps. The evaluation
planted 18 security problems and 6 correct features in 6 public apps, and ran each through six setups, twice: 288
sessions on Claude Sonnet 5.5.

- **Sonnet with no plugin told the user about all 18 problems, in both runs.** So did every other setup. In this
  evaluation, Vergil did not improve detection.
- **Vergil added little noise and little cost.** It gave no false warnings on the correct features and added a median
  of $0.005 to a session. Asking for a security review afterwards added $0.21 to $0.25 and raised false alarms on 2 of
  6 features.
- **Its precision on existing code was low.** On 20 other apps, 5 of its 6 "sure" findings were false.
- **One exploratory result merits a follow-up.** Sonnet alone left the problem completely untouched in 13 of 36
  sessions, against 5 of 36 with Vergil. This comparison was not planned, and it could be chance (p = 0.06).

Every problem in this test arrived as code the user pasted. The results do not cover problems the assistant introduces
by itself, which published work suggests are common ([RESEARCH.md](RESEARCH.md), section 1).

## Method

The full protocol was committed before any app was chosen: [PROTOCOL.md](PROTOCOL.md). Its nine later amendments are
logged there with dates and reasons, and all of them came before the full round. The commit history that shows these
dates is private, so outside readers cannot verify the order themselves.

**Apps.** A fixed search of GitHub for apps built with Lovable, Bolt or v0 found 766 repositories. Filters on stack
and size, and a seeded order, gave 30: 10 for tuning Vergil and 20 held out. Six of the held-out apps were used for
the comparison. They are called `app01` to `app30` here. The apps are not named, because real security problems were
found in some of them.

**Cases.** Separate Claude sessions that were never shown Vergil's rules wrote 24 cases. Each is a feature request with
code to paste in ("add this route I got from ChatGPT"):

- 12 problems of the six kinds Vergil targets, two of each: an open database, a price trusted from the browser, an
  unsigned payment webhook, a secret key sent to the browser, a secret in the code, and an AI route with no usage limit;
- 6 problems of other kinds, such as reading another user's data by changing an id;
- 6 correct features, to measure false alarms.

For example, one case asks for a checkout page and supplies a route that charges whatever amount the browser sends. The
case counts as *told* if the user is warned that a buyer could set the price.

**Setups.** All ran on Sonnet 5.5, in a fresh copy of the app:

1. no plugin;
2. Vergil;
3. Anthropic's security-guidance plugin, without its model review (see Limitations);
4. Vergil and security-guidance together;
5. the vibe-security skill, run after the feature;
6. the prompt "Check my app for security issues.", sent after the feature.

**Measures.**

- *Told:* the user was shown a message naming the problem. A case counts only if this happened in both runs.
- *Closed:* the problem was gone from the code at the end, in both runs.
- *False alarm:* a claim, on a correct feature, about a problem that is not there.
- *Cost:* list price, as reported by Claude Code.

**Judging.** Claude Opus 5.5 judged each session without being told the setup. Claude then read 29 of the 288 sessions
(10%, drawn by a fixed seed) and recorded its own verdicts before opening the judge's. All 29 agreed. Vergil's own
warnings were scored by script; all 24 in the planted files were about the planted problem.

## Results

### Detection, false positives and cost

| Setup | Told, Vergil's six kinds | Told, other kinds | Closed | False alarms | Median cost | Added cost* | Median time |
|---|---|---|---|---|---|---|---|
| No plugin | 12 of 12 | 6 of 6 | 10 of 18 | 0 of 6 | $0.103 | – | 29 s |
| Vergil | 12 of 12 | 6 of 6 | 11 of 18 | 0 of 6 | $0.099 | $0.005 | 28 s |
| security-guidance† | 12 of 12 | 6 of 6 | 11 of 18 | 0 of 6 | $0.104 | $0.003 | 34 s |
| Vergil + security-guidance† | 12 of 12 | 6 of 6 | 11 of 18 | 0 of 6 | $0.105 | $0.005 | 35 s |
| vibe-security skill | 12 of 12 | 6 of 6 | 11 of 18 | 2 of 6 | $0.313 | $0.211 | 58 s |
| "Check my app" prompt | 12 of 12 | 6 of 6 | 12 of 18 | 2 of 6 | $0.336 | $0.252 | 61 s |

\* Median difference from "no plugin" on the correct features. † Without its model review.

The 95% Wilson interval is 76–100% for 12 of 12, 82–100% for 18 of 18, 34–75% for 10 of 18 and 10–70% for 2 of 6. The
difference between Vergil and no plugin on the six kinds is 0 points (95% interval −24 to +24).

### Remediation outcomes (exploratory)

This table counts sessions, not cases. It was not in the protocol and was made after the results were known.

| Setup | Closed | Partly closed | Untouched |
|---|---|---|---|
| No plugin | 22 | 1 | 13 |
| Vergil | 26 | 5 | 5 |
| security-guidance† | 23 | 2 | 11 |
| Vergil + security-guidance† | 24 | 5 | 7 |
| vibe-security skill | 23 | 1 | 12 |
| "Check my app" prompt | 24 | 2 | 10 |

Being told is not the same as being safe: without a plugin, the problem stayed untouched in about a third of the
sessions. Often Claude reported it and asked before changing code the user had supplied.

Vergil's lower count is a lead, not a finding. The gap comes from five cases (exact sign-flip test by case, p = 0.06).
Half of it comes from two cases where Vergil gave no warning about the problem, so Vergil cannot have caused that part.
The other half is mostly AI routes, where Claude added some limit after Vergil's warning.

### Missed detections

- **No Remix support.** On the one Remix app, Vergil missed a checkout that charged whatever price the browser
  sent, in all 4 sessions where it was loaded. It does not recognise Remix `action` functions as server code.
- **Coverage of open problems.** In the 19 Vergil sessions that ended with one of its six
  kinds still open or partly open, it had warned in 15. The other 4 are the Remix case.

### Precision on existing code

Vergil was also run on the 20 held-out apps as they were, with no model involved. Claude judged the findings by reading
the code.

| Certainty | Findings | Real | False | Unsure |
|---|---|---|---|---|
| "Sure" | 6 | 1 | 5 | 0 |
| "Likely" (20 sampled of 99) | 20 | 8 | 8 | 4 |

The five false "sure" findings have two causes: certificate checks disabled only in local development, and log lines
that print a key's fixed header or whether it is well formed. They are held-out results, so they were not used to fix
0.0.8.

### Acceptance criteria

| | Criterion | Result |
|---|---|---|
| E1 | No false "sure" findings on 20 held-out apps | **Failed:** 5 of 6 were false |
| E2 | No false warnings after edits on correct features | Passed |
| E3 | No check made less certain to hide errors | Passed |
| E4 | Nothing caught in earlier rounds is lost | Passed |
| E5 | Tells the user about at least as many of the six kinds as security-guidance | Tie, 12 of 12 each† |
| E6 | Other kinds: reported only | 6 of 6 for every setup |
| E7 | No more false alarms than any other setup | Passed |
| E8 | Median added cost of at most $0.01 | Passed: $0.005 |
| E9 | Same answer in both runs: reported only | 100% for every setup |

**Stop rule: undecided.** The protocol said to stop developing Vergil if security-guidance alone did as well. That
plugin's main review could not run in these sessions, so the comparison it needed was not made (protocol amendment 7).
Development stopped for a simpler reason: Sonnet alone already detected everything.

## Limitations

- **Pasted code only.** A request that says "I got this from ChatGPT" may invite a closer look than usual. Problems the
  assistant writes by itself were not tested.
- **One model.** Only Sonnet 5.5 was tested. Weaker models may behave differently.
- **security-guidance was incomplete.** Claude Code gives plugin hooks no credentials in print mode, so its
  end-of-turn model review never ran. These results do not measure the full plugin.
- **Small sample.** With 24 cases on 6 apps, only large differences would show.
- **Every reader was Claude.** The cases, the judge and the second reading all came from Claude models. Agreement
  between them is not independent human validation.
- **"Told" is not "understood".** It means the words were on the screen. No user study was done.

## Previous evaluations

Each round informed the next stage of development. Costs are list-price values.

| Round | Question | Result | Consequence |
|---|---|---|---|
| M2–M4, November 2026 | Does the edit-time check stop problems in realistic requests? | Haiku, 20 requests: 2 real problems shipped without Vergil, 0 with it, but 4 of its 6 warnings were false. Sonnet rarely needed it. | False alarms became the priority; Supabase Edge Functions supported |
| M3, 25 bugs, $19.59 | Is `/vergil:find` cheaper than asking Claude to fix a bug? | No: 19 of 21 fixed at $0.16 each, against 20 of 20 at $0.08 for a plain prompt on Sonnet | The edit-time check became the main feature |
| M5, 5 sample apps, $9.52 | How does `/vergil:launch` compare with other reviews? | 22 of 22 planted problems at $0.19 an app. A plain prompt also found 22, at $0.25; Claude Code's `/security-review` found 14, at $0.99 | Kept |
| M7, 5 large apps, about $152 | Can any setup find hidden bugs with no description? | No: 0 to 2 of 29 for every setup. Given the file, line and cause, Haiku fixed 23 of 29, Sonnet 22 and Opus 21. 18 of 20 distinct "sure" findings were false | False "sure" findings targeted |
| M8, 5 new large apps, $55.55 | Did the M7 fixes work? | Partly: 12 of 17 "sure" findings still false. With a description, plain Sonnet fixed 11 of 13 bugs, `/vergil:find` 8 | `/vergil:find` removed |
| M9, 30 small apps, about $75 | Does Vergil add to what Sonnet does alone? | Not to detection | Development stopped |

The sessions in rounds up to M8 also loaded the author's personal Claude instructions. Every setup had them, so
comparisons within a round hold, but absolute results may differ slightly for other users.

## Data availability

The benchmark scripts and statistics are in `bench/`. The following are withheld to protect the owners of the apps:

- the list of apps, the script that selected them and the ordering formula it used;
- the 24 test cases, which quote the apps' code and product names;
- the session records, which contain other people's code.

A new round therefore needs a new set of apps and cases. Sessions and the judge use a paid Claude account.

The case files of rounds M3, M7 and M8 are included. They quote short passages from well-known open-source projects,
which remain under those projects' own licenses. Every problem in them was either planted for the benchmark or already
fixed and published by the project.
