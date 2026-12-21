# Recollector

A plain Markdown work system in Git for teams with a human at the wheel and agents in the code.

You say what you want in your own words, and your agents do the work. You never have to read the records or babysit a
lead agent all day. Recollector ships as a small, dependency-free core (14 modules) with two optional Claude Code
bindings (`claude-code` and `billing-guard`).

## Start

Requires Node 22 or later.

```sh
npx recollector init                  # once per project (turns billing-guard on by default)
npx recollector init --claude-code    # also wire Claude Code hooks into .claude/settings.json
npx recollector init --mail           # also add the GitHub Actions mail wipe-guard workflow
npx recollector board                 # what needs you first, what is running, and what is stale
```

`init` creates `records/` (`words/`, `work/`, `procedures/`), `HANDOFF.md`, a short `Records` section in `AGENTS.md`
(plus `CLAUDE.md` importing it), and Git merge rules in `.gitattributes` (including field-by-field work-item merging
and `merge=union` for words, views, and append-only logs). Pass `--starter` to copy four starter procedures, `--config`
to write `records/config.json`, or `--no-billing-guard` to skip the default billing guard.

## Billing guard on by default

`billing-guard` is an optional binding, and `init` turns it on by default in `.claude/settings.json` and prints that it
did. It is a `PreToolUse` hook that refuses starting a Fable session or any session at `xhigh` or `max` effort while
allowing Sonnet and Opus at `medium` or `high`. Pass `--no-billing-guard` to `init` or `install-hooks` to skip it, or
run `recollector billing-guard install` to put it back.

## The five records

All five records are plain Markdown files with YAML-style front matter under `records/`.

| Record | What it holds | The rule the core enforces |
| --- | --- | --- |
| **Words** (`records/words/YYYY-MM-DD.md`) | Every message from the person, verbatim, stamped by the system clock, with a cite | Recorded idempotently by `word`, `word --from-transcript`, or a hook. Never accepts an invented timestamp. Only these approve anything. |
| **Decisions** (`records/decisions/*.md`) | One-line rulings citing the person's words: the record of why a rule exists | Newest words win. A rule moved into a procedure step is archived automatically so it lives in one place, and `--supersedes` updates that step in place. |
| **Procedures** (`records/procedures/*.md`) | One page per job with one `owner:`, its one `tool:`, the words only that job uses (`when:`), and the commands it owns (`on:`) | Printed whole by `brief`, and named in one line by hooks when relevant and unread in the last two hours. `procedures --lost` lists any cited rule that fell out. |
| **Specs** (`spec <product>`) | One view per product, generated from decisions with `--spec` and words naming it | Agent rulings without the person's words must name a `--test` that proves them. |
| **Work** (`records/work/*.md`) | One item per deliverable with holder, next step, due time, minutes, and proof | Closing with `--proof` verifies the commit on its home branch (or local branch offline) or the passing run log. |

## Core features

- **`brief <task>`** prints the matching decisions, procedure, `tool:` line, product spec, open work, and the person's
  words. Run it before starting any task or asking a question.
- **`before <draft>`** checks anything leaving an agent (a reply, mail, prompt, or public text). It stops only on exact
  rules (leaked keys, forbidden commands or phrases, public-text rules, or questions already answered). Related rules
  print as non-blocking reminders. Pass `--ok "<why>"` for a real exception.
- **`word`** and **`word --from-transcript <file>`** record user quotes idempotently using the system clock, redact
  secrets, and clamp any transcript timestamp to the system clock.
- **`decide "<rule>" --words <cite>`** records a decision. Add `--into <procedure>` to put a job rule straight into its
  procedure step and auto-archive the redundant non-pinned decision. Add `--spec <product>` to file a product rule.
- **`item open|update|done|decline|merge`** keeps work current under a re-entrant lock with atomic writes, `--due`,
  `--minutes`, and `--proof commit:<sha>@<branch>|run:<log>|mail:<commit>`. `item update` refuses a status starting
  with `done` (use `item done --outcome`).
- **`board [<lane>] [--holder WHO] [--compact]`** answers "how is it going" from the records, scoped to the caller's
  lane or holder first with other lanes or holders collapsed into one summary line. **YOUR MOVES** sits at the top, and
  `--compact` stays within 4,096 bytes.
- **`watch`** and **`session-start`** keep recurring duties (`watch add <name> --at HH:MM --every 1d --do "<duty>"`)
  and branch, mail, or run waits in `records/watches.json`, portable across accounts and harnesses. Scope with
  `--lane`, `--holder`, or watch names.
- **`mail`** is built into core (set `mail: {enabled: false}` in `records/config.json` to opt out). Send, list, read,
  and close messages on an orphan Git branch, open board items with `--ask`, and wait asynchronously with
  `mail watch <name>` (waking at once on asks).
- **`reconcile`**, **`burn`**, **`health`**, **`today`**, **`history`**, and **`now`** detect Git and record drift,
  flag unsupported rules and oversized record sets, check custom numeric budgets, and summarize open work without
  crashing on corrupt files.
- **`packets`**, **`return`**, **`land`**, and **`deploy-notes`** package self-contained briefs for outside workers,
  file patch or zip returns onto `returns/` branches (configurable via `returns.branchPrefix`), verify clean landing
  diffs, and inspect deploy gates.
- **`push`** renders views, commits record changes, pulls, merges work items field by field and `watches.json` by name,
  and retries safely when two agents write at once.
- **`check`** reports corrupt front matter, broken JSON/JSONL, conflict markers, broken cites, and future timestamps
  across all record types.

## Optional bindings

Two thin bindings under `plugins/` connect Claude Code to the core without changing what the records say:

- **`claude-code`** (`plugins/claude-code.mjs`) — Claude Code hooks (`start`, `compact`, `prompt`, `send`, `stop`,
  `pre`, `tool`, `history`) and `install-hooks` ([claude-code.md](claude-code.md)).
- **`billing-guard`** (`plugins/billing-guard.mjs`) — `PreToolUse` guard refusing Fable and `xhigh`/`max` sessions (on
  by default in `init`).

## Commands

```
init [--config] [--mail] [--claude-code] [--starter] [--no-billing-guard]
brief [--all] [--limit N] [--full] <words...>
before <draft file...|-|text> [--kind KIND] [--ok WHY] [--show]
decide "<one line>" --words CITES [--into PROCEDURE[:STEP]|charter] [--spec PRODUCT [--test TEST]] [--pin] [--supersedes ID]
job open <title> --holder X
jobs [<job-id>]
item open|idea <title> --job <job-id> [--holder X] [--due WHEN] [--minutes N] [--tags a,b] [--proof EVIDENCE]
item update|done|decline <id> [--next TEXT] [--due WHEN] [--minutes N] [--note TEXT] [--outcome TEXT] [--proof EVIDENCE]
board [<lane>] [--holder WHO] [--compact] [--all]
watch [add <name> --branch B|--mail DIR|--run ID|--at HH:MM [--every 1d] --do DUTY [--lane L] [--holder H] | list [--lane L] [--holder H] [--all] | remove <name> | <name>...] [--once]
session-start [--lane L] [--holder H] [--all] [--no-fetch]
today
history <topic>
reconcile [--fetch] [--write] [--full]
burn [--archive ID --because WHY]
now [--days N] [--holder NAME] [--full]
word [--tags a,b] [--context TEXT] [--from-transcript FILE] <quote>
note <cite> "<what those words decide>" [--supersedes CITE]
spec [<product>] [--full]
procedure --title TEXT --body TEXT [--when WORDS] [--tool CMD] | procedure update <id> [--replaced CITES]
procedures --lost
lane <id> [--goal CITE] [--mine]
park "<topic>" --match REGEX [--except REGEX] --words CITES | unpark <id> --words CITES | parked [<id>]
shipped "<what>" --commit SHA --home BRANCH | shipped --list
deploy-notes <product> [path] [--procedure ID] [--full]
return <zip|text> <name> [--base REF] [--item ID] [--worker NAME] [--branch BRANCH] [--no-push]
land <check|push> [<tree>] [--branch BRANCH] [--remote REMOTE] [--force]
packets <build|file|status|shared|settled> ...
budgets | health [--quick]
mail <send|list|read|watch|done|clean|check|restore>
run <name> [--lane LANE] [--branch BRANCH] -- <command...> | runs [<name>]
worker <id> job|word [note]
billing-guard [check|install [--settings PATH] [--user]]
hook start|compact|prompt|send|stop|pre|tool|history
install-hooks [--settings PATH] [--user] [--all] [--no-billing-guard]
tidy | render [--check] | check
push [-m "<message>"]
```

Use `--root PATH` to select a project directory and `--body -` to read Markdown from stdin. See
[guides/leading.md](guides/leading.md), [guides/delegating.md](guides/delegating.md), and [CHANGELOG.md](CHANGELOG.md).

## Settings

`records/config.json` is optional. Supported keys include `timezone`, `tzLabel`, `lanes`, `mainBranches`, `holders`,
`inputs`, `mail`, `returns`, `budgets`, `deployNotes`, `packets`, `billingGuard`, `guard`, `secretPatterns`, and
`before`.

## Test

From a source checkout:

```sh
node --test 'tool/**/*.test.mjs'
```

MIT license. Zero runtime dependencies.
