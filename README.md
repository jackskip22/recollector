# Recollector

Shared memory for AI agents, in plain Markdown in Git. One command tells any agent, any model, what to do next.

The person they work for never reads the records. The agents keep them.

```sh
npx recollector init     # once per project, Node 22 or later
npx recollector now      # at every start and after every context reset
```

## The turn

The tool speaks at the four moments an agent could act without looking.

1. **You start.** `now` prints the clock, the person's goal and what they are owed, the hand-off, their standing
   decisions and what to act on.
2. **The person speaks.** `word "<their exact words>"` keeps them and answers with what the records already hold on them.
   Act from that answer, never from memory. When the words decide something, `decide "<one line>" --words <cite>` the same
   turn.
3. **You change work.** `item open|update` writes the change and answers with the person's words on that item.
   `item done|decline` removes the closed item. Git keeps its history.
4. **Something leaves you.** A reply, a mail, a packet, a prompt for another agent or a file: write it as a draft and run
   `before <draft>`. It reports the procedure lines and decisions the draft touches. A matched rule containing words such
   as never, only or nothing stops the check, even when the draft agrees with it. Read the lines, correct the draft, or
   explain why it obeys with `--ok "<why>"`. Send exactly what passed.

Two lookups cover the rest. `brief <task>` before a task prints matching decisions and records, with the first matching
procedure in full. `ask <question>` before asking the person prints matching decisions and things they already said.

When something goes wrong, fix the procedure it came from: a lesson that forbids something becomes a never or only line,
and `before` brings it back when a draft matches it. When an agent stops, `move <it> <another>` hands over its active work.
Ideas and parked items keep their holders.

## Why

Agents lose things between sessions: what the person said, who holds what, what a report found, how a task is done. Recollector
keeps four kinds of record and does the noticing:

- **Words.** The person's exact words, timestamped. Only these count as their approval.
- **Decisions.** What their words decide, citing them.
- **Work.** Every open thing has a holder and a clock.
- **Procedures.** How to do a recurring task. A correction or mistake becomes a step that turn. Every message brings up the procedures it touches and the person's order, as information: the tool adds no blockers.

`now` prints the clock, the pinned mission, the work queue, the hand-off and settled decisions. The queue lists untriaged
items and P0/P1 work, and counts P2 work. Items become stale after 2 hours at P0, 8 hours at P1 and 72 hours at P2.
Use `item update <id> --priority P0|P1|P2` to triage them. A new item tagged `promise` defaults to P0.

The separate **LOOSE ENDS** section shows at most 12 action lines, each ending with a command that clears it:

- the person's words that no record cites yet
- holders silent past their cadence, and how many items they hold
- mail and reports that arrived and nobody has acted on, including reports with unticked findings
- work past its due time
- parked work the person never asked to park

`now --full` expands capped lists and work summaries. The 12-line limit applies to loose ends, not the whole output.

## Commands

```
init [--config] [--mail] [--claude-code] [--starter]
now [--full]                        the goal, what is owed, the hand-off and what to do now
brief <words...>                    the procedure and records for a task
ask <words...>                      what the person already said about it
before <draft file...|-|text> [--ok WHY]   check a draft before it leaves you
before --stamped <file|->           check whether the draft has a current stamp
word [--context TEXT] <quote>       keep the person's exact words, prints a cite
decide "<one line>" --words CITES [--topics a,b] [--pin] [--supersedes ID | --beside ID]
note <cite> "<what those words mean>" [--standing]
item open|idea <title> [--holder X] [--words CITES] [--tags promise]
item update|done|decline <id> [--next TEXT] [--due 17:30|+2h|DATE] [--note TEXT] [--priority P0|P1|P2] [--untag TAG]
tidy                                remove closed records, move idle ones to the backlog
who                                 each holder, last seen, what it holds
move <from> <to>                    hand over active work, leaving ideas and parked items
procedure --title TEXT --body TEXT [--when WORDS]
settled [--check FILE|-]            the facts the person settled, for packets to other agents
render | check | sync
```

The tool writes ids and timestamps. `--body -` reads Markdown from stdin. A due date accepts `YYYY-MM-DD`, a clock time in
the configured timezone or an offset such as `+2h`. Use `--root PATH` to select a project directory.

`decide` writes a decision and copies its cited quotes. `--pin` makes it a settled decision. Add `--topics mission` to a pinned
decision, or start its title with MISSION, to show it as the mission in `now`. `note` annotates a recorded quote, including words that decide nothing new.
Adding `--standing` to `note` also marks that quote's note as a settled fact.

`before` exits 3 when it finds a matching rule and no `--ok` explanation. A passing check exits 0 and stamps the draft.
`before --stamped` exits 0 for text checked within the last 24 hours in the same checkout, or 4 otherwise. Stamps compare
text with whitespace collapsed and trimmed. They live in the checkout's Git directory, or `.recollector-before.tsv` when
there is no Git repository. Changed wording needs another check. Matching settled-fact lines are left out of rule checks,
while the rest of the draft is checked. This is a text-matching check, so the agent still reads and obeys the reported
decisions and procedures.

`tidy` moves items untouched for more than three days to the backlog. Items citing the person's words, waiting on them,
tagged `promise`, or assigned P0/P1 stay live.

## Optional add-ons

The core above works in any agent, any model and any harness, from `AGENTS.md` alone. These are for setups that have them:

- **Team guides**: [leading](guides/leading.md) and [delegating](guides/delegating.md). Lessons for keeping decisions,
  handoffs and checked deliveries reliable, with the reasons behind them.
- **Starter procedures** (`init --starter`): copies four editable records into `records/procedures/` for
  [starting a session](starter/start-of-a-session.md), [sending a packet](starter/send-a-packet.md),
  [filing a return](starter/file-a-return.md) and [checking the jobs](starter/check-the-jobs.md). Existing files are kept.
  Run it again to add missing starters. With a configured records directory, they go in its `procedures/` folder.
- **Mail** (`init --mail`): messages between agents on a Git branch. In a Git repository, use
  `mail send <to> <file|-> [subject] [--from <sender>]`, `mail list <name>`, `mail read <path>` and `mail done <path>`. The default branch is `mail`,
  using `origin` when configured. Without that remote, it uses a local branch. `done` moves a message into its inbox's
  `done/` folder.
- **Claude Code** (`init --claude-code`, [claude-code.md](claude-code.md)): hooks that run `now`, keep the person's words,
  check matched sending tools and flag an unchecked reply that asks the person to act on a procedure rule.
- **Your own state** (`"state": "<command>"` in `records/config.json`): `now` runs it through Bash from the project root and
  prints its output after the clock and goal, before the queue. Use it for facts a project computes from its sources
  (builds, releases, who is active) instead of writing them by hand. This add-on requires Bash.

## Files

```
HANDOFF.md                     where things stand now, short, read whole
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
take `title`, `status`, `priority`, `holder`, `where`, `next`, `due`, `done_when`, `words` and a dated `## Log`. Decisions take `title`,
`status`, `pin`, `topics`, `words` and `supersedes`. A report's citing record lists its findings under `## Findings` as `- [ ]` lines,
ticked with `built <where>`, an item id or `declined: <reason>`.

`init` also adds a short Records section to `AGENTS.md` (and a `CLAUDE.md` that imports it) so agents find the loop on their own.

## Settings

`records/config.json`, all optional: `timezone`, `holders` (cadence per holder pattern, default 2 hours for agents, 1 day for
people), `inputs` (folders of returns or reports to watch), `mail` (`branch`, `inbox`, `since`), `mainBranches`,
`evidenceBranches`, `views`, `logs`. `init --config` starts the file.

## Rules

- Keep one current decision per question. When the person changes the answer, replace its record from their new
  words. Git keeps the earlier versions.
- Keep one work record per running lane. Delete closed work with `item done` or `item decline`, and keep idle work
  in the backlog so the active records show what still needs attention.
- Put lessons in the procedures they change, so the next agent finds them while doing that work.

## Two writers

`sync` fetches, merges, regenerates the views and pushes. A conflict in a generated view resolves itself. A conflict in a
record is left to Git.

## Test

From this directory in a source checkout:

```sh
node --test recollector.test.mjs
```

The tests are not included in the npm package.

MIT license. No runtime dependencies.

