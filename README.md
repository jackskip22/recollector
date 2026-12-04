# Recollector

Shared memory for AI agents, in plain Markdown in Git. One command tells any agent, on any model, what to do next.

The person they work for never reads the records. The agents keep them.

```sh
npx recollector init     # once per project, Node 22 or later
npx recollector now      # at every start and after every context reset
```

## The turn

The tool speaks at the four moments an agent could act without looking.

1. **You start.** `now` prints, in about 6 KB, the fundamentals, the person's goal, what waits, what they are owed, and
   what to act on.
2. **The person speaks.** `word "<their exact words>"` keeps them and answers with what the records already hold on them.
   Act from that answer, never from memory. When the words decide something, run `decide "<one line>" --words <cite>` the same
   turn.
3. **You change work.** `item open` writes the item and answers with the person's words on it. `item update` prints one line
   confirming the item ID and what changed. `item done|decline` removes the closed item. Git keeps its history.
4. **Something leaves you.** A reply, a mail, a packet, a brief, a prompt for another agent, or a public doc: write it as a
   draft and run `before <draft>`. It stops (exit 3) only when the draft breaks a rule:
   - a leaked API key, token, or private key (never echoed in output)
   - a forbidden command, path, or phrase named in a procedure or `records/config.json`
   - a public-text rule (such as no semicolons) on a public draft
   - a question to the person that a live cited or pinned decision already answers
   - a positively asserted `never`, `only`, or `nothing` rule in a procedure that applies to that kind of draft

   Other related procedure rules print as short non-blocking reminders. Fix a violating draft, or pass `--ok "<why>"` for a
   rare real exception. Send exactly what passed.

One lookup covers the rest. Run `brief <task or question>` before a task, and before asking the person anything, to print
matching decisions, records, and past words, with the first matching procedure in full.

When something goes wrong, fix the procedure it came from. Write prohibitions with `never`, `only`, or backticked forbidden
commands (such as ``never `git stash` ``), so `before` catches real breaks without tripping on topic words.
Ideas and parked items keep their holders.

## Why

Agents lose things between sessions: what the person said, who holds what, what a report found, and how a task is done.
Recollector keeps four kinds of record and does the noticing:

- **Words.** The person's exact words, timestamped. Only these count as their approval.
- **Decisions.** What their words decide, citing them.
- **Work.** Every open thing has a holder and a clock.
- **Procedures.** How to do a recurring task. A correction or mistake becomes a step that turn.

`now` prints, in about 6 KB, the fundamentals, the pinned mission, the work that waits, the promises, the loose ends, and one
line per open item. `now --full` prints everything else: decisions, the handoff, the person's words, and every list. Open
items are ordered by priority. Items become stale after 2 hours at P0, 8 hours at P1, and 72 hours at P2.
Use `item update <id> --priority P0|P1|P2` to triage them. A new item tagged `promise` defaults to P0.

The **LOOSE ENDS** section shows six lines (the newest uncited words, then the first others), each ending with a command that
clears it, and a count of the rest:

- the person's words that no record cites yet
- holders silent past their cadence, and how many items they hold
- mail and reports that arrived and nobody has acted on, including reports with unticked findings
- work past its due time
- parked work the person never asked to park

`now --full` lists them all.

## Commands

```
init [--config] [--mail] [--claude-code] [--starter]
now [--full]                        the goal, what is owed, the handoff, and what to do now
brief <words...>                    decisions, procedures, work, and the person's words on a task or a question
before <draft file...|-|text> [--kind KIND] [--ok WHY] [--show]
                                    check a draft before it leaves you: stops only on a broken rule
before --stamped <file|->           check whether the draft has a current stamp
word [--context TEXT] <quote>       keep the person's exact words, prints a cite
decide "<one line>" --words CITES [--topics a,b] [--pin] [--once WORK] [--supersedes ID | --beside ID]
note <cite> "<what those words mean>"
item open|idea <title> [--holder X] [--words CITES] [--tags promise]
item update|done|decline <id> [--next TEXT] [--due 17:30|+2h|DATE] [--note TEXT] [--priority P0|P1|P2] [--untag TAG]
tidy                                remove closed records, move idle ones to the backlog, archive retired decisions
procedure --title TEXT --body TEXT [--when WORDS] [--on COMMANDS]
board [lane] [--compact|--all]      one lane's goal words, what is in flight, waiting, next and landed
lane <id> [--name TEXT] [--match RE] [--goal CITE --excerpt TEXT] [--mine]
settled [--check FILE|-]            fundamentals and pinned decisions, for packets to other agents
render | check
```

The tool writes IDs and timestamps. `--body -` reads Markdown from stdin. A due date accepts `YYYY-MM-DD`, a clock time in
the configured timezone, or an offset such as `+2h`. Use `--root PATH` to select a project directory.

`decide` writes a decision and copies its cited quotes. `--pin` makes it a settled decision. Add `--topics mission` to a pinned
decision, or start its title with `MISSION`, to show it as the mission in `now`. `note` annotates a recorded quote, including
words that decide nothing new. `--once <work id or tag>` marks a one-off decision about that work: `tidy` archives it when
the work has no live item.

### How `before` works

`before` detects the draft's kind (`message`, `mail`, `packet`, `brief`, `public`, or `general`) from its path and structure,
or uses `--kind <kind>` when you pass it. Procedures can scope their rules with `scope: public` (or a comma-separated list of
kinds) in front matter.

- **Exit 0 (PASS):** stamps the draft and prints `PASS`, preceded by at most three short non-blocking reminders if the draft
  touches related procedure rules. `--show` prints every touched line, decision, and settled fact.
- **Exit 3 (STOP):** prints only the broken rules and any contradicted or already-answering decisions.
- **`--ok "<why>"`:** overrides a stop, stamps the draft, and logs both the reason and the waived rule IDs so `now --full`
  surfaces rules that cause false stops.
- **`before --stamped`:** exits 0 for text checked within the last 24 hours in the same checkout, or 4 otherwise. Stamps
  compare text with whitespace collapsed and trimmed and live in the checkout's Git directory (or `.recollector-before.tsv`
  outside Git). Changed wording needs another check.
- Matching `FUNDAMENTALS` and `SETTLED` lines are left out of rule checks while the rest of the draft is checked (secret
  detection always checks the full draft).

`tidy` moves items untouched for more than three days to the backlog. Items citing the person's words, waiting on them,
tagged `promise`, or assigned P0/P1 stay live.

## Optional add-ons

The core above works in any agent, any model, and any harness, from `AGENTS.md` alone. These are for setups that have them:

- **Team guides**: [leading](guides/leading.md) and [delegating](guides/delegating.md). Lessons for keeping decisions,
  handoffs, and checked deliveries reliable, with the reasons behind them.
- **Starter procedures** (`init --starter`): copies four editable records into `records/procedures/` for
  [starting a session](starter/start-of-a-session.md), [sending a packet](starter/send-a-packet.md),
  [filing a return](starter/file-a-return.md), and [checking the jobs](starter/check-the-jobs.md). Existing files are kept.
  Run it again to add missing starters. With a configured records directory, they go in its `procedures/` folder.
- **Mail** (`init --mail`): messages between agents on a Git branch. In a Git repository, use
  `mail send <to> <file|-> [subject] [--from <sender>]`, `mail list <name>`, `mail read <path>`, and `mail done <path>`. The
  default branch is `mail`, using `origin` when configured. Without that remote, it uses a local branch. `done` moves a
  message into its inbox's `done/` folder.
- **Claude Code** (`init --claude-code`, [claude-code.md](claude-code.md)): hooks that run `now`, keep the person's words,
  check matched sending tools, and flag an unchecked reply that breaks a rule.
- **Your own state** (`"state": "<command>"` in `records/config.json`): `now` runs it through Bash from the project root and
  prints its output after the clock and goal, before the queue. Use it for facts a project computes from its sources
  (builds, releases, who is active) instead of writing them by hand. This add-on requires Bash.

## Files

```
HANDOFF.md                     where things stand now, short, read whole
records/fundamentals.md        optional short standing lines (12 max, 20 words each)
records/words/YYYY-MM-DD.md    the person's words
records/decisions/*.md         decisions, one file each, with the person's quotes
records/work/*.md              work items with a dated log
records/backlog.md             one line per idle item
records/procedures/*.md        how-tos
records/config.json            optional settings
docs/open-work.md              generated work view, never edit
docs/procedures.md             generated procedure view, never edit
```

Every record is front matter (`key: value` lines between `---`) and Markdown, and agents may edit them by hand. Work items
take `title`, `status`, `priority`, `holder`, `where`, `next`, `due`, `done_when`, `words`, and a dated `## Log`. Decisions
take `title`, `status`, `pin`, `topics`, `words`, and `supersedes`. Procedures take `title`, `when`, `on`, `scope`, `words`,
and `tags`. `on` names the commands a procedure governs, as comma-separated plain substrings or `/regex/` entries matched
against a tool call or a draft: the PreToolUse hook prints the procedure's steps just before such a command runs, and
`before` prints them for a draft that names one. Nothing refuses: a rule the project already learned is in front of the
agent at the moment it acts. A report's citing record lists its findings under `## Findings` as `- [ ]` lines, ticked with `built <where>`, an item
ID, or `declined: <reason>`.

`init` also adds a short Records section to `AGENTS.md` (and a `CLAUDE.md` that imports it) so agents find the loop on their
own.

## Settings

`records/config.json`, all optional: `timezone`, `holders` (cadence per holder pattern, default 2 hours for agents, 1 day for
people), `inputs` (folders of returns or reports to watch), `mail` (`branch`, `inbox`, `since`), `mainBranches`,
`evidenceBranches`, `views`, `logs`, `synonyms`, `secretPatterns`, and `before` (`forbid` array of `{id, pattern, rule, kinds}`
hard rules). `init --config` starts the file.

## Rules

- Keep one current decision per question. When the person changes the answer, replace its record from their new
  words. Git keeps the earlier versions.
- Keep one work record per running lane. Delete closed work with `item done` or `item decline`, and keep idle work
  in the backlog so the active records show what still needs attention.
- Put lessons in the procedures they change, so the next agent finds them while doing that work.

## Changes

See [CHANGELOG.md](CHANGELOG.md).

## Test

From this directory in a source checkout:

```sh
node --test recollector.test.mjs
```

The tests are not included in the npm package.

MIT license. No runtime dependencies.
