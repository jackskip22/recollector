# Recollector

The memory of a project that agents work on. You say what you want in your own words. Every agent, on any account and in
any tool, starts from the same records: what you said, what was decided, what is open, and what you still wait for.

Plain Markdown in your own Git repository. One command, no dependencies, no server.

## Start

Node 22 and Git 2.38 or later.

```sh
npx recollector init                  # once in a project
npx recollector init --claude-code    # with Claude Code: your messages are saved by themselves
npx recollector board                 # what needs doing first
```

`init` makes `records/`, a short section in `AGENTS.md` that tells any agent how to use it, and `HANDOFF.md`. Commit them. On a
second machine or account clone the project, nothing else is needed. The examples below leave out `npx`.

## What an agent sees first

```
BOARD: project overview, 2026-12-23 21:39
THEY ASKED, STILL OPEN (3). Finish one before new work, or say on its item what stops it:
- BUILT, NOT OUT, 17h still: A faster search | asked 22 Dec 17:41 | on task/fast-search | the lead [a-faster-search]
- 9h still: The export keeps page numbers | asked 22 Dec 23:06 | Ada [the-export-keeps-page-numbers]
- NOBODY HOLDS IT, 5h: "can you also make the icon a bit darker" [2026-12-23#w-...]
THEY SENT A FILE NO RECORD NAMES (1). Read it now, and name it on the item it belongs to:
- survey-results.csv, 8h ago [2026-12-23#w-...]
ONLY ON THIS MACHINE (1). Push each, or it goes when the machine does:
- task/new-menu: 2 commits, the oldest 50m old
WITH THE PERSON (1 in 7 days). Take each as sent, installed or done unless they say otherwise. Never ask:
- 23 Dec 08:34: app-1.2.aab: for the store
```

Work gets lost in these few ways, so they come first:

- **You asked and nobody finished.** The item that holds your order is named once nobody has moved it for six hours. Finished
  work that never went out stands at the top until it does.
- **You asked and nobody wrote it down.** An order no item holds is named by your own words, at once. A new item
  takes the order it plainly belongs to, or shows the nearest ones to choose from.
- **You sent something and nobody read it.**
- **It exists on one machine only.**
- **You were handed something.** It is written down as handed over, and `check` stops a message that asks whether you did it.

A sync loses nothing of either side: what a merge dropped is put back, and an item closed on one machine and changed on
another stays open.

## Eight commands

| Command | What it does |
| --- | --- |
| `save "<words>"` | keeps the person's words exactly, with the time and a cite |
| `about <topic>` | everything known on it: their words, decisions, the procedure, open work. Run it before a task or a question |
| `decide "<rule>" --words <cite>` | records a decision with the words behind it. The newest words win |
| `item open`, `update`, `done` | work: who holds it, the next step, and the proof when it is done |
| `board` | one screen: what to do first |
| `ship "<what>" --commit <sha> --home <branch>` | what went out, and whether its commit is safe. `--to-person` for what the person was handed |
| `check <file>` or `check "<text>"` | a reply, a mail or a public text before it leaves: leaked keys, broken rules, questions already answered |
| `sync` | commits, merges and pushes the records |

`recollector <command> --help` prints its options. An option a command does not have stops it before anything is done.

## The records

Markdown files under `records/`, readable without Recollector.

| Folder | One file is |
| --- | --- |
| `words/` | a day of what the person said, word for word. Only these approve anything |
| `decisions/` | one ruling in one line, citing their words |
| `procedures/` | how one job is done, on one page: `decide --procedure`. With Claude Code it comes up when a command in its `on:` runs |
| `work/` | one piece of work with holder, next step and proof |

Two agents can write at once, on two machines too. Words and logs merge line by line, work items field by field. Where both
set one field the newer stands, and the item's log says what the other was.

## Plug-ins

Name them in `records/config.json`, for example `{"plugins": ["mail", "./tools/weather.mjs"]}`.

- **`walls`**: remembers which sites refuse your machines and says so before the next try. On unless `"walls": false`.
- **`texts`**: the words of an app in every language beside one main version: what is missing, what changed since it was
  translated, what is too long, and a sheet with only that for a translator. The settings are at the top of its file.
- **`mail`**: messages between agents on a Git branch of their own.
- **`reconcile`**: finds work that landed and is still open, and finished branches nobody merged.
- **`deliver`**: hands work to outside workers, files what comes back and checks the work before it goes in.
- **`claude-code`**: the hooks for Claude Code. See [claude-code.md](claude-code.md).
- **`billing-guard`**: refuses the most expensive sessions. Off unless `init --billing-guard`.

**Your own** is one file. It can add commands, and lines at four moments. The first three need the Claude Code hooks:

```js
export const plugin = {
  name: 'weather',
  commands: {weather: (root, cfg, flags, words) => console.log('sunny')},
  lines: {
    start: (root, cfg, input) => [],     // a session starts
    command: (root, cfg, input) => [],   // before a command runs
    result: (root, cfg, input) => [],    // after it ran
    board: (root, cfg) => ['Rain at noon'],
  },
}
```

## Duties and waits

```sh
recollector watch add report --at 08:40 --every 1d --do "read the night's results"
recollector watch add trial --on 2027-01-18 --at 09:00 --do "read the trial's result"
recollector watch add review --branch task/fast-search
recollector watch report trial review      # an agent runs this in the background: it ends when one falls due
```

They live in the records, so any agent on any account can take them over.

## Settings

`records/config.json` is optional: `timezone`, `mainBranches` and `homeBranches` (where finished work belongs), `plugins`,
`unfinished` (`quietHours`, `days`), `secretPatterns`. Rules of your own go in `before` and `rules`.

[Leading a team](guides/leading.md), [delegating work](guides/delegating.md), [changes](CHANGELOG.md).

MIT license.
