# Recollector

Shared memory for AI agents, in plain Markdown in Git. One command tells any agent, any model, what to do next.

The person they work for never reads the records. The agents keep them.

```sh
npx recollector init     # once per project, Node 22 or later
npx recollector now      # at every start and after every context reset
```

## Why

Agents lose things between sessions: what the person said, who holds what, what a report found, how a task is done. Recollector
keeps four kinds of record and does the noticing:

- **Words.** The person's exact words, timestamped. Only these count as their approval.
- **Intent.** What their words decide, citing them.
- **Work.** Every open thing has a holder and a clock.
- **Procedures.** How to do a recurring task. A lesson becomes a step.

`now` prints the hand-off, then at most 12 lines to act on, each ending with the command that clears it:

- the person's words that no record cites yet
- holders silent past their cadence, and how many items they hold
- mail and reports that arrived and nobody has acted on, including reports with unticked findings
- work past its due time
- parked work the person never asked to park

## The loop

1. `now` at start and after every reset.
2. `brief <task>` before a task. It prints the matching procedure first.
3. `ask <topic>` before asking the person anything. It prints what they already said.
4. When the person says something: `word "<their words>"`. It looks up every name in their words across the records and prints how each was done before (its procedure, the hand-off line, the newest work). Act from that, never from memory. Then `intent` or `item` citing it, the same turn.
5. When something goes wrong: fix the procedure it came from.
6. When an agent stops: `move <it> <another>` hands over all it held.

## Commands

```
init [--config] [--mail]
now [--full]                        the hand-off and what to do now
brief <words...>                    the procedure and records for a task
ask <words...>                      what the person already said about it
word [--context TEXT] <quote>       keep the person's exact words, prints a cite
intent --title TEXT --words CITES   record what they decided
item open|idea <title> [--holder X] [--words CITES]
item update|done|decline <id> [--next TEXT] [--due 17:30|+2h|DATE] [--note TEXT]
who                                 each holder, last seen, what it holds
move <from> <to>                    hand over every open item
procedure --title TEXT --body TEXT [--when WORDS]
render | check | sync
mail send|list|read|done            optional mail between agents on a Git branch
```

The tool writes ids and timestamps. `--body -` reads Markdown from stdin.

## Files

```
HANDOFF.md                     where things stand now, short, read whole
records/words/YYYY-MM-DD.md    the person's words
records/intent/<area>/*.md     decisions
records/work/*.md              work items with a dated log
records/procedures/*.md        how-tos
records/config.json            optional settings
docs/*.md                      generated views, never edit
```

Every record is front matter (`key: value` lines between `---`) and Markdown, and agents may edit them by hand. Work items
take `title`, `status`, `holder`, `where`, `next`, `due`, `done_when`, `words` and a dated `## Log`. Intent takes `title`,
`kind`, `status`, `words` and `supersedes`. A report's citing record lists its findings under `## Findings` as `- [ ]` lines,
ticked with `built <where>`, an item id or `declined: <reason>`.

`init` also adds a short Records section to `AGENTS.md` (and a `CLAUDE.md` that imports it) so agents find the loop on their own.

## Settings

`records/config.json`, all optional: `timezone`, `holders` (cadence per holder pattern, default 2 hours for agents, 1 day for
people), `inputs` (folders of returns or reports to watch), `mail` (`branch`, `inbox`, `since`), `mainBranches`,
`evidenceBranches`, `views`, `logs`. `init --config` starts the file.

## Two writers

`sync` fetches, merges, regenerates the views and pushes. A conflict in a generated view resolves itself. A conflict in a
record is left to Git.

## Test

```sh
node --test recollector.test.mjs
```

MIT license. Two files, no dependencies.
