# Recollector

Shared memory for AI agents, in plain Markdown in Git. One command tells any agent, any model, what to do next.

The person they work for never reads the records. The agents keep them.

```sh
npx recollector init     # once per project, Node 22 or later
npx recollector now      # at every start and after every context reset
```

## The turn

The tool speaks at the three moments an agent could act without looking.

1. **You start.** `now` prints the clock, the hand-off, the person's standing principles and what to act on.
2. **The person speaks.** `word "<their exact words>"` keeps them and answers with what the records already hold on them: the
   procedure, the hand-off line, the newest work and their earlier words. Act from that answer, never from memory. Then
   `intent` or `item` citing the word, the same turn.
3. **You change work.** `item open|update|done|decline` writes the change and answers with the person's words on that item.
   Parking it without their word says so.

Two lookups cover what the tool cannot see. `brief <task>` before a task prints its procedure first. `ask <question>` before
asking the person prints the nearest things they already said.

What the person settled stays settled. `settled` prints those facts to head every packet you send another agent, and
`settled --check <draft>` flags each line of your message that touches one, so a worker's doubt never reaches them.

When something goes wrong, fix the procedure it came from. When an agent stops, `move <it> <another>` hands over all it held.

## Why

Agents lose things between sessions: what the person said, who holds what, what a report found, how a task is done. Recollector
keeps four kinds of record and does the noticing:

- **Words.** The person's exact words, timestamped. Only these count as their approval.
- **Intent.** What their words decide, citing them.
- **Work.** Every open thing has a holder and a clock.
- **Procedures.** How to do a recurring task. A lesson becomes a step.

`now` prints the clock, the hand-off and the standing principles, then at most 12 lines to act on, each ending with the command that clears it:

- the person's words that no record cites yet
- holders silent past their cadence, and how many items they hold
- mail and reports that arrived and nobody has acted on, including reports with unticked findings
- work past its due time
- parked work the person never asked to park

## Commands

```
init [--config] [--mail]
now [--full]                        the hand-off and what to do now
brief <words...>                    the procedure and records for a task
ask <words...>                      what the person already said about it
settled [--check FILE|-]            the facts they settled, and a draft checked against them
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
