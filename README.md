# Recollector

A plain Markdown work system in Git for teams with a human at the wheel and agents in the code.

You say what you want in your own words, and your agents do the work. You never have to read the records or babysit a
lead agent all day. Recollector is thin and modular: one small core with zero dependencies holds the essentials, and you
plug in team mail, hooks, packets, deploy checks, budgets, or the billing guard as needed.

## Start

Requires Node 22 or later.

```sh
npx recollector init                          # once per project (turns billing-guard on by default)
npx recollector init --claude-code            # also wire Claude Code hooks into .claude/settings.json
npx recollector init --with mail,packets      # opt into plug-ins in records/config.json
npx recollector board                         # what needs you first, what is running, and what is stale
```

`init` creates `records/` (`words/`, `work/`, `procedures/`), `HANDOFF.md`, a short `Records` section in `AGENTS.md`
(plus `CLAUDE.md` importing it), and union-merge lines in `.gitattributes`. Pass `--starter` to copy four starter
procedures, `--mail` to enable team mail and its wipe-guard workflow, `--config` to write `records/config.json`, or
`--no-billing-guard` to skip the default billing guard.

## Billing guard on by default

`billing-guard` is a plug-in, and `init` turns it on by default in `.claude/settings.json` and prints that it did. It is
the one hard stop on tool calls: a `PreToolUse` hook that refuses starting a Fable session or any session at `xhigh` or
`max` effort while allowing Sonnet and Opus at `medium` or `high`. Pass `--no-billing-guard` to `init` or
`install-hooks` to skip it, or run `recollector billing-guard install` to put it back.

## The five records

All five records are plain Markdown files with YAML-style front matter under `records/`.

| Record | What it holds | The rule the core enforces |
| --- | --- | --- |
| **Words** (`records/words/YYYY-MM-DD.md`) | Every message from the owner, verbatim, stamped by the system clock, with a cite | Recorded by the hook or `word`, never with an invented time. Only these approve anything. |
| **Decisions** (`records/decisions/*.md`) | One-line rulings citing the owner's words, written into the procedure or spec they govern | Newest words win. A superseded decision points to what replaced it. |
| **Procedures** (`records/procedures/*.md`) | One playbook per job, 12 judgment steps at most, naming its one `tool:` | Printed by `brief` and before its command runs. Retired quotes are flagged automatically. |
| **Specs** (`spec <product>`) | One view per product, generated from decisions with `--spec` and words naming it | Lead rulings without the owner's words must name a `--test` that proves them. |
| **Work** (`records/work/*.md`) | One item per deliverable with holder, next step, due time, minutes, and proof | Closing with `--proof` verifies the commit on its home branch or the passing run log. |

## The five verbs

- **`brief <task>`** prints the matching decisions, procedure, `tool:` line, product spec, open work, and owner words.
  Run it before starting any task or asking the owner a question.
- **`before <draft>`** checks anything leaving an agent (a reply, mail, prompt, or public text). It stops only on exact
  rules (leaked keys, forbidden commands or phrases, public-text rules, or a question to the owner that does not name one
  of their four areas: release scope, priority order, what they made or people see, or what bills them). Related rules
  print as non-blocking reminders. Pass `--ok "<why>"` for a real exception.
- **`decide "<rule>" --words <cite>`** records a decision and, with `--into <procedure>:<step>` or `--spec <product>`,
  writes it straight into the playbook or product spec it governs.
- **`item open|update|done|decline|merge`** keeps work current with clock timestamps, `--due`, `--minutes`, and
  `--proof commit:<sha>@<branch>|run:<log>|mail:<commit>`.
- **`board [<lane>]`** answers "how is it going" from the records, never from memory. **YOUR MOVES** sits at the top
  (items tagged `owner`, ranked by due time with next step and minutes estimate), followed by in-flight, waiting, and
  next work. Items past due or past their stale window show `STALE`, and open items whose `--proof` commit or packet
  port commits are already on their home branch show `PROOF ON BRANCH: close it`.

## Plug-ins

The core (`core.mjs`) stays under 1,500 lines and never imports any plug-in. Each plug-in lives in its own file under
`plugins/` and uses only Node built-ins and the core API (`readRecords`, `writeItem`, `printProcedure`). Enable plug-ins
with `init --with <name,...>`:

- **`billing-guard`** (`plugins/billing-guard.mjs`) — `PreToolUse` guard refusing Fable and `xhigh`/`max` sessions (on
  by default in `init`).
- **`claude-code`** (`plugins/claude-code.mjs`) — Claude Code hooks (`start`, `compact`, `prompt`, `send`, `stop`,
  `pre`, `tool`) and `install-hooks` ([claude-code.md](claude-code.md)).
- **`mail`** (`plugins/mail.mjs`, wrapping `mail.mjs`) — team mail between lead agents on an orphan Git branch, with
  `--ask` board items and wipe alarms.
- **`packets`** (`plugins/packets.mjs`) — build and file outside-worker packets, track launch 5 minutes after the owner
  next writes on `board`, and mark shared zips on the machine once the owner writes after send.
- **`deploy-notes`** (`plugins/deploy-notes.mjs`) — print the deploy procedure, product spec, and every gate found on a
  target page or folder before deploying.
- **`budgets`** (`plugins/budgets.mjs`) — standard `health` checks plus custom numeric file, line, and count budgets.

## Where tool lessons live

Project-specific tool lessons live in your project's own tools (for example your release, deploy, CI, or packet
scripts), never in the Recollector package. When a mistake repeats, fix the script that owns the job with a test and
keep that script named on its procedure's `tool:` line. The core's only part in that is `brief` printing the procedure's
`tool:` line whenever the job comes up.

## Commands

```
init [--config] [--mail] [--claude-code] [--starter] [--with PLUGINS] [--no-billing-guard]
brief [--all] [--limit N] [--full] <words...>
before <draft file...|-|text> [--kind KIND] [--ok WHY] [--show]
decide "<one line>" --words CITES [--into PLAYBOOK[:STEP]|charter] [--spec PRODUCT [--test TEST]] [--pin] [--supersedes ID]
item open|idea <title> [--holder X] [--due WHEN] [--minutes N] [--tags a,b] [--proof EVIDENCE]
item update|done|decline <id> [--next TEXT] [--due WHEN] [--minutes N] [--note TEXT] [--outcome TEXT] [--proof EVIDENCE]
board [<lane>] [--compact] [--all]
now [--days N] [--holder NAME] [--full]
word [--tags a,b] [--context TEXT] <quote>
note <cite> "<what those words decide>" [--supersedes CITE]
spec [<product>] [--full]
procedure --title TEXT --body TEXT [--when WORDS] [--tool CMD] | procedure update <id>
lane <id> [--goal CITE] [--mine]
shipped "<what>" --commit SHA --home BRANCH | shipped --list
deploy-notes <product> [path] [--procedure ID] [--full]
packets <build|file|status|shared|settled> ...
budgets | health [--quick]
billing-guard [check|install [--settings PATH] [--user]]
hook start|compact|prompt|send|stop|pre|tool
install-hooks [--settings PATH] [--user] [--all] [--no-billing-guard]
mail <send|list|read|done|clean|check|restore>
tidy | render [--check] | check
```

Use `--root PATH` to select a project directory and `--body -` to read Markdown from stdin. See
[guides/leading.md](guides/leading.md), [guides/delegating.md](guides/delegating.md), and [CHANGELOG.md](CHANGELOG.md).

## Settings

`records/config.json` is optional. Supported keys include `timezone`, `tzLabel`, `plugins`, `lanes`, `mainBranches`,
`holders`, `inputs`, `mail`, `budgets`, `deployNotes`, `packets`, `billingGuard`, `guard`, `secretPatterns`, and
`before`.

## Test

From a source checkout:

```sh
node --test 'tool/**/*.test.mjs'
```

MIT license. Zero runtime dependencies.
