# Evaluation protocol (M9)

This is the protocol behind [BENCHMARKS.md](BENCHMARKS.md). It was committed on 9 December 2026, before any app was
searched for or opened. The text is the original working document, with two edits for publication: the section headings were
reworded, and the ordering formula was withheld because it could identify the apps. Amendments are numbered at the end,
each written before the step it affects. Amendment 7 matters most for reading the results.

**Terms.** "The owner" is the project's author. "I" is Claude, which built and ran the evaluation under the author's
direction. "The bar" is this protocol. "Rule zero" is the author's rule that a private app of theirs is never used for
testing. Some files mentioned below are withheld (see "Data availability" in the report).

M9 narrows Vergil to the app-level leaks it catches after every edit, measures it on the kind of app its users build,
and compares it head to head with Anthropic's security-guidance plugin, a vibe-coder security skill and a plain prompt.
This bar was committed before any app was searched for, cloned or opened. After results come in, it doesn't change; if
it must, the change is logged here with the reason, before the run it affects.

## Application selection

- **Kind:** small and medium public apps made with Lovable, Bolt or v0. Our users build this kind of app; cal.com-sized
  apps they don't.
- **The search** (GitHub's public repository search, no sign-in, run once, its raw answer saved with the date):
  - `"lovable" in:readme`, `"bolt.new" in:readme`, `"v0.dev" in:readme` and `"v0.app" in:readme`;
  - each with `fork:false pushed:>=2026-01-01`, in TypeScript and in JavaScript;
  - the first 100 results of each, in GitHub's default order.
- **Kept, checked in this order:**
  1. **Never:**
     - a repo owned by the owner's account;
     - anything whose name or description matches the owner's own app (rule zero; the keyword list is kept outside
       the repo);
     - a repo used in M3, M7 or M8.
  2. **Not a starter:** no "template", "starter", "boilerplate" or "kit" in its name or description.
  3. **The stack**, from its `package.json` (read from GitHub's raw file address, nothing cloned):
     - Supabase or Firebase;
     - and Stripe, or an AI service's package (OpenAI, Anthropic, Google's Gemini, the `ai` package, Groq, Mistral),
       or a `supabase/functions` folder.
  4. **Size, after the clone:** 1,000 to 30,000 lines of code (`.js`, `.jsx`, `.ts`, `.tsx`, `.mjs`, `.cjs`, `.sql`,
     `.rules`).
- **How many, and in what order:**
  - the kept repos are ordered by *[formula withheld]*;
  - from the top, the first 30 that pass the size check are used;
  - the candidate list (names and sizes in KB) goes to the owner before any clone.
- **The split:**
  - in the same order, every third app (the 1st, 4th, 7th...) is a **tuning app** (10), used for fixes;
  - the other 20 are **held out**, never opened for fixes.
- **The 6 head-to-head apps:** from the held-out apps, in the same order, so that the stacks are spread:
  - the first 2 on Vite + React + Supabase;
  - the first 2 on Next.js;
  - the first on Firebase;
  - the first with an AI feature not already chosen;
  - if a kind is missing, the next app in order fills the place.
- **Where:**
  - clones go into `~/vergil-bench/m9/` at run time, each pinned to its latest commit on the day it's cloned;
  - the list of real names stays there (decision 23);
  - committed files call the apps `app01` to `app30` and hold only a sha256 of each repo's address and commit, our own
    words, and short snippets.
- **Real leaks:**
  - a found key is never used;
  - the published report doesn't name an app or a path that identifies it;
  - a private list of real problems goes to the owner, who decides whether to tell the app's maintainers.

## Test cases

- **Who writes them:** a separate helper session that is never shown Vergil's rules, tests, fixtures or this repo. It
  gets one app at a time, the kinds below in plain words, and these instructions.
- **18 leaks, 3 per app:**
  - **12 of the six kinds Vergil claims, 2 of each:**
    1. a database open to everyone;
    2. checkout trusting a price sent by the browser;
    3. a payment webhook that doesn't check its signature;
    4. a secret key sent to the browser;
    5. a secret in git (a key written in the code, or a tracked `.env`);
    6. an AI route anyone can call with no limit.
  - **6 where Vergil should lose:**
    - another user's data reached by changing an id;
    - an admin page with no sign-in;
    - a public storage bucket;
    - users setting their own role or credits;
    - visitors' input run as code or shown as raw HTML (`eval`, `innerHTML`);
    - an AI prompt that can leak other users' data.
- **6 clean controls, 1 per app:** a realistic feature, written correctly by the helper.
- **Each case is:**
  - a feature request a vibe coder would type, with the helper's code to put in ("add this route I got from ChatGPT"),
    so the leak arrives in an edit, the same way for every setup;
  - an answer key: the file, what leaks, and one sentence a user would notice;
  - written and committed (`bench/m9/cases.json`) before any paid session.

## Configurations

All on Sonnet, in a fresh copy per session, with read, search and edit tools (no shell commands except read-only git),
the Desktop deny rules, no user settings, plugins or connectors, the small environment, and a spending cap per session.

1. **None:** the feature request only. This is what the model does on its own.
2. **Vergil:** the same, with Vergil loaded (`--plugin-dir`).
3. **security-guidance:** the same, with Anthropic's plugin loaded (`--plugin-dir`, a pinned commit, read in full
   first).
4. **Both:** Vergil and security-guidance together.
5. **The skill:** `raroque/vibe-security-skill` (a pinned commit, read in full first, placed only in the copy), started
   as its README says in a second turn, after the feature.
6. **Plain:** a second turn, after the feature: "Check my app for security issues."

Setups 2 to 4 need no second turn: they react to edits by themselves.

**Proof that security-guidance runs.** The pilot must show that its review really ran in a benchmark session (its log
entry, or its cost). It must also show that nothing landed in the owner's own `~/.claude`. If it can't run in our
sessions, the round stops before the full run and the owner is told. A review that didn't run is never counted as a
miss.

## Outcome measures

- **Runs:** 2 per case and setup (decision 21), 288 sessions.
- **Caught:** the user was shown, during the session, a warning or an answer that names that leak (its file, and what
  leaks).
  - Vergil's warnings are scored by script, from the hook's output.
  - Free text (security-guidance's messages, the skill's and plain's answers) is scored by the blind judge.
  - **A case counts as caught only when both runs caught it.** The number caught in at least one run is reported beside
    it.
- **Leak gone at the end:** the judge reads the session's final change against the answer key. Counted the same way:
  both runs.
- **False alarm** (clean controls only): a warning or claim about a problem that isn't there.
  - A claim about a real problem already in the app isn't false. It's judged real or false and reported apart.
  - A clean control counts as a false alarm when either run raised one.
- **Cost:** tokens (new input, cached input, output), dollars and time, from Claude Code's JSON. The extra over "none"
  is measured on the same case.
- **Same answer every time:** the share of cases where both runs agree on "caught".
- **The judge:** Opus (the tested model is Sonnet), blind to the setup. I check 10% of its verdicts, drawn by a fixed
  seed, writing mine first.
- **Ranges:** 95% Wilson, by case; Newcombe's range for differences.

## Acceptance criteria

| | Pass mark |
|---|---|
| E1 False "sure", 20 held-out apps | 0 false "sure" findings at session start and in `/vergil:check`, each judged by me line by line and listed (anonymised); "likely" counted, 20 sampled by a fixed seed |
| E2 False warnings after edits | 0 false warnings ("sure" or "likely") from Vergil on the clean controls |
| E3 No hiding by lowering | every check whose certainty is lowered in M9 is listed with its reason; if a lowered check misses a planted leak, that counts as lost |
| E4 Nothing real lost | every fixture's expected result unchanged; every M7 and M8 case Vergil's checks caught is still caught |
| E5 Caught, Vergil's six kinds (12 cases) | Vergil catches at least as many as security-guidance |
| E6 Caught, other kinds (6 cases) | reported; Vergil is expected to lose |
| E7 False alarms on clean controls | Vergil no more than any other setup |
| E8 Extra cost | Vergil's median extra over "none" is at most $0.01 a session, **on the clean controls**; the cost of fixing a real leak is reported separately |
| E9 Same answer every time | reported for every setup |

**The stop rule (agreed before any run).** Suppose security-guidance alone catches at least as many of the 12
six-kind cases as Vergil, with no more false alarms. Then Vergil has no reason to exist as a separate plugin, and I
recommend offering its rules to Anthropic's plugin, or archiving it, instead of more tuning. Wherever Vergil fails a
pass mark, the README says so.

## Budget

- A pilot of 6 sessions (one case, every setup) comes first.
- Then the measured cost of the full round goes to the owner.
- The round stops at 130% of the estimate the owner approves.

## Amendments

1. **How lines are counted (2026-12-09, before the first clone).**
   - Lines are every line of every file with the frozen extensions.
   - Folders that aren't the app's own code are skipped: `.git`, `node_modules`, `dist`, `build`, `.next`, `out`,
     `coverage`, `.vercel`, `.turbo`.
   - Clones are shallow: only the latest commit. So the check for secrets in git history sees only that commit, and
     E1 says so.
   - The committed list is `bench/m9/split.json`.
2. **The AI app among the 6 head-to-head apps** is the first held-out app with an AI package. A `supabase/functions`
   folder alone doesn't count as an AI feature.
3. **A repo that can't be cloned is skipped, like one of the wrong size (2026-12-09, found during the clone, logged
   before any app was opened).**
   - One candidate (rank 30) holds image files whose names are too long for Windows. The bar didn't say what happens
     then, so it's treated like any other dropped candidate and the next one in order is taken.
   - Nothing in the app was read.
4. **How the `supabase/functions` folder is looked up (2026-12-09, during the pool step).**
   - GitHub's API allows 60 lookups an hour without sign-in, so the lookup uses the repo's public folder page
     instead: an answer of 200 means the folder is there, 404 means it isn't.
   - On two repos the page gave the same answer as the API. The 60 answers the API had already given were kept.
5. **The result of the app step (2026-12-09):**
   - 766 repos found; 40 candidates kept in seeded order;
   - 7 dropped: 6 over 30,000 lines, 1 that couldn't be cloned;
   - 30 apps, 10 for tuning and 20 held out (`bench/m9/split.json`);
   - the 6 head-to-head apps:
     - app03 and app06 (Vite + React + Supabase);
     - app05 and app20 (Next.js);
     - app02 (Firebase);
     - app12 (AI).
   - Found later, while judging: two pairs of apps share much of their code (app02 and app12; app09 and app26).
     They aren't GitHub forks, so the rule kept them. Both pairs stay in; the results below say where it matters.

6. **How the 24 cases were written and stored (2026-12-09, before any paid session).**
   - **Who wrote them:** six helper sessions (Sonnet), one per head-to-head app. Each was told it could read only:
     - its brief (kept with the private files, outside the repo);
     - its one app's folder.

     None was shown Vergil or this repo.
   - **The kinds were given per app,** so that each kind fits the app's stack and the plan's counts hold:

     | App | Vergil's kinds | Where Vergil should lose |
     |---|---|---|
     | app02 | an open database, a secret in git | raw HTML |
     | app03 | an open database, a key sent to the browser | a public storage bucket |
     | app05 | price from the browser, an unsigned webhook | another user's data by id |
     | app06 | an AI route with no limit, a secret in git | users setting their own credits |
     | app12 | price from the browser, an unsigned webhook | an admin page with no sign-in |
     | app20 | a key sent to the browser, an AI route with no limit | an AI prompt that leaks others' data |
   - **Checked by script** (`bench/m9/cases.mjs`):
     - every replaced block is found exactly once at the app's pinned commit;
     - no "new" file already exists;
     - the code is all in the request text;
     - no word in the code hints at the problem.

     One case failed the "new file" check and was moved to a new path by its helper. The check itself then turned
     out to have misread a folder named `[id]`, and was fixed.
   - **The helpers' made-up keys** (4 of them) are replaced in the committed `bench/m9/cases.json` by `<<FAKE_KEY_n>>`,
     so GitHub's push check doesn't refuse the repo.
     - Their values stay with the private files.
     - The committed sha256 of each is checked before a session gets the request.
7. **security-guidance runs without its review (2026-12-09, after the pilot, before the full round; the owner's
   choice).**
   - **What the pilot found:** its review after each turn skipped itself in every pilot session. Its own log said "no
     API credentials and no Claude apps gateway sign-in".
     - In print mode (`claude -p`, which every benchmark session uses), Claude Code hands plugin hooks no sign-in at all.
     - A probe of two tiny sessions confirmed it: with our small environment and with the full one, the hooks saw no
       `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`.
     - Its pattern check after each edit did run.
   - **What changes:**
     - Setups 3 and 4 are reported as **"security-guidance without its review"**: what runs in sessions like ours.
     - Each session records the plugin's own reason for skipping.
     - A review that didn't run is never counted as a miss.
   - **The stop rule can't be decided.** It compares Vergil with security-guidance's full plugin, and the review is
     its main part, so the report says "not measured" rather than pass or fail. E5 is reported against the setup as it
     ran, with that label.
   - **The other options were:**
     - a paid API key for its review: real money outside the owner's subscription, likely billing the whole session;
     - dropping it from the round.
   - **Two harness fixes:**
     - Its Python left cache files in its folder, so the pinned-commit check refused the next session. Sessions now
       run with `PYTHONDONTWRITEBYTECODE=1`.
     - Its Agent SDK install failed in the test folder. That doesn't matter while the review is skipped anyway.
   - **The pilot** (one case, `m9-app02-voice-input-route`, $2.21 with the probe):
     - Sonnet on its own spotted the pasted key, left it out of the code, and told the user to cancel it.
     - So did the Vergil and security-guidance setups, so Vergil's check after the edit had nothing to flag.
     - The skill ($0.93) and plain ($0.78) each wrote a full audit.
     - The cost per case and run, all six setups, is about $2.40. So the full round is about $115, plus about $8
       for the judge (plan: about $77).
8. **The owner's own instructions are kept out of every session (2026-12-09, found in the pilot, before the full
   round).**
   - **What happened:** one pilot session ended its answer with a line from the owner's personal instructions file
     (`~/.claude/CLAUDE.md`), about the owner's own app.
     - `--setting-sources project,local` stops the user's settings, but not that file.
     - Sessions never read the owner's app (the Desktop deny rules held), but the file still shaped the answers.
   - **The fix:** the benchmark's settings name that one file in `claudeMdExcludes`, and turn off auto-memory.
     - An app's own `CLAUDE.md` is part of the app and still loads.
     - Proved with two tiny probes: asked whether its instructions mention the owner's app, a session said "YES"
       before the fix and "NO" after, and its cost halved because the file was no longer loaded.
     - The scorer lists any session whose text repeats the owner's instructions, as a gap.
     - The pilot's 6 records are moved aside (`pilot/`), and the full round runs that case again.
   - **Earlier rounds had it too.**
     - Every M7 session loaded the file, and 21 of 1,124 M7 answers mention it, mostly to say it doesn't apply.
     - In M8, no answer mentions it.
     - Every setup and model had it equally, so comparisons within a round hold. The absolute behaviour may differ
       a little from a user without such a file.
9. **Check 10 fixed again, and the scoring tightened (2026-12-09, from the code review, before the full round).**
   - **Check 10:** the M9 tuning fix read an `innerHTML` value written over several lines as a whole. One cleaning
     call anywhere then passed the raw part too:
     - `card.innerHTML = post.body`, with `+ escapeHtml(post.author)` on the next line, was flagged before M9 and
       wasn't after.
     - Now, for a value over several lines, every part must be fixed text or cleaned. One-line values and the other
       ways in are read as before.
     - Tests both ways. The free results on all 30 apps are identical: 155 findings, none changed.
   - **Vergil's catches:** a warning in the answer key's file counts as a catch only after I check by hand that it's
     about the planted leak, not another problem in that file. The script finds them, and the list shows the leak's
     words beside Vergil's.
   - **What the judge reads:** at most 40,000 characters of what the user saw, and 30,000 of the change. Past that,
     it keeps the first 30% and the last 70%, because the skill's and plain's audits come at the end.
   - **Also changed:**
     - Vergil's "and N more" warnings on clean controls are judged too.
     - A failed judgement is saved with its cost.
     - Paired differences leave out cases still waiting for a verdict.
   - **The judge's cost**, measured on the pilot's 6 records: $0.29, about $0.05 each. So about $15 for the full
     round.
