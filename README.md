# Recollector

The memory of a project that agents work on. You say what you want in your own words. Every agent, on any account and in
any tool, starts from the same records: what you said, what was decided, what is open, and what you still wait for.

Plain Markdown in your own Git repository. One command, no dependencies, no server.

## Start

Node 22 and Git 2.40 or later.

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

## The commands

| Command | What it does |
| --- | --- |
| `save "<words>"` | keeps the person's words exactly, with the time and a cite |
| `about <topic>` | everything known on it: their words, decisions, the procedure, open work. Run it before a task or a question |
| `decide "<rule>" --words <cite>` | records a decision with the words behind it. The newest words win |
| `item open`, `update`, `done` | work: who holds it, the next step, and the proof when it is done |
| `board` | one screen: what to do first |
| `ship "<what>" --commit <sha> --home <branch>` | what went out, and whether its commit is safe. `--to-person` for what the person was handed |
| `check <file>` or `check "<text>"` | a reply, a mail or a public text before it leaves: leaked keys, broken rules, questions already answered |
| `job`, `jobs` | work you give to another agent, and where it stands |
| `sync` | commits, merges and pushes the records |

`recollector <command> --help` prints its options. An option a command does not have stops it before anything is done.

## Projects

```sh
recollector project start "Bird Atlas" --names "field guide" --words <cite>
recollector project bird-atlas
```

```
Bird Atlas [bird-atlas] | Ada
Every bird of the coast, with its call.
OPEN (1):
- Owls | Bo | next: draw the feathers [owls]
LATER (1), in this order. Nobody begins one before the person says so:
1. A winter edition | "some day a winter edition, not yet" [a-winter-edition]
WHAT THEY SAID ABOUT IT (14, newest first):
- 2026-03-02 09:14: "the owls look great, make the calls louder" (2026-03-02#w-20260302-091405a1)
```

New work goes to the project its words name, and says so when they name none or several. Every message that names one is found from its
page. Nothing is filed by hand.
`item idea "<what>"` keeps something for later. `projects` lists them all.

## Jobs for other agents

Give work to any agent, in any tool, on any account, see where it stands without asking, and reach it from wherever you are.

```sh
recollector job start "Make the search twice as fast" --to Ada --by 13:00 --words <cite>
```

It prints three lines to hand over. The agent runs `npx recollector job take make-the-search-twice-as-fast`, which prints the
whole brief and marks the job as begun. Then:

| Command | What it does |
| --- | --- |
| `job say "<line>"` | reports. Branch and commit are filled in, and what the worker was told since is shown |
| `job say --needs`, `--waits`, `--done` | a question only the lead can answer, a run it waits for with `--until`, a finished piece. Done is refused while its work is only on that machine or in no commit, and shows the next job given to that worker |
| `job say --yes <commit>`, `--no <commit> "<why>"` | the word of a second reader. A no stands until a new commit |
| `job tell <job> "<words>"` | something new for the worker, by the job's name or theirs. With Claude Code it shows while they work, elsewhere with their next report |
| `job answer <job> "<words>"` | answers its question, which stands until then |
| `job give <job> --to Bo` | the same job to somebody else, or with something new in it. What was made for it before stays on the list until it is out |
| `jobs` | one line for each, what needs you first |
| `jobs <commit>` | whose it is, who read it, which branches hold it, and what took its place |
| `jobs --wait` | for the background: ends when a job needs you and you have not seen it yet, not for every report |
| `jobs pause`, `resume`, `close` | at a limit, after it, and at the end. Closing a job that is out closes its item |

```
JOBS (5 open, 3 need you):
- NOT TAKEN, 52m: Bo | Phone photos in the painter | wake it: session-9 [photos]
- NEEDS YOU, 12m: Cy | The new menu | which color? [menu]
- DONE, NOT LANDED, 17h: Ada | A faster search | task/search 1f0c2d9a7b3e [search]
- AT WORK, 4m: Di | The export keeps page numbers | half of the tests are green [export]
- WAITS, 1h 5m: Ed | The next release | for the long run until 2026-12-24 02:00 UTC [release]
```

What a job says is checked against Git: a branch that moves is a sign of life, and work counts as out when its change is there, after a
rebase, a pick or a squash too, until it is taken back. A job stays on the list while a word on it was not heard or a piece of its work is
not out: a question, a warning after it was done, what somebody made before it went to another. Closing one over that takes a why.

Each job is one page on the branch `recollector-jobs`, with the brief on top and a log that only grows. Nothing is checked out for it, any
number of machines can write at once, and what is said is on disk before it is sent, so nothing is lost when the network or the command ends.

In `records/config.json`, all optional: `{"jobs": {"brief": "records/how-we-work.md", "reader": true, "start": {"codex": ["codex", "exec"]}}}`.
`brief` is a page every job gets, `reader` asks for a second reader's yes, and `job start ... --with codex` starts the agent itself.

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
- **`flaky`**: a test that fails now and then is written down once, with who looks after it. The next agent that meets it reads that and goes
  on, where it would play it again and again to prove its change innocent. `recollector flaky` lists them. A test that guards somebody's
  data is never put on the list. On unless `"flaky": false`.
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
