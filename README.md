# Recollector

A work system for a software team whose developers are AI agents. It keeps the team's memory in plain Markdown in Git,
and it speaks at the moments an agent is about to act.

You are the owner. You say what you want in your own words, and your agents do the work. You never read the records.
The agents keep them, and the tools keep the agents honest.

```sh
npx recollector init --claude-code   # once per project (Node 22 or later), with the hooks for Claude Code
npx recollector now                  # every agent, at every start and after every context reset
```

The hooks record your words as you type them, which rule 1 rests on. In another harness, run plain `init` and the
agent records your words itself with `word`.

## The seven rules

Recollector holds every project it runs to the same seven rules. `now` prints them first, and each one is carried by
something the tool runs, so no agent has to remember it.

| Rule | What runs it |
| --- | --- |
| 1. Only the owner's recorded words approve anything. Newest words win. Cite them, never put words in their mouth. | The prompt hook records your words as they arrive, and `decide` refuses a cite that names no recorded words |
| 2. Times, hashes, cites and done come from tools, never typed. | Every record and mail header is stamped by the tool, and cites resolve against the recorded words |
| 3. One tool per job. Work done three times becomes its tool that turn, named on its playbook. A lesson becomes a line of the tool. | The tool hook notices a command run three times and says to make it a tool, and `health` counts scripts no playbook names |
| 4. A rule lives in one playbook and prints when its job runs. | `decide --into` puts the rule there, and the tool hook prints the playbook when its command runs |
| 5. Done is evidence: a commit on its home branch, a green run, a file the person has. What ships is built from its home branch. | `item done --proof` checks the evidence, and `shipped` keeps NOT SAVED on every board until the commit is home |
| 6. Never idle. A stopped job moves at once. A wait is a watcher. | `health` shows stale items and silent holders |
| 7. What bills the owner and what people see change only on their words. | `before` stops a question to you that names none of your four things (listed under [What stops an agent](#what-stops-an-agent)), and `health` says when the project's billing guard hook is missing |

An agent forgets everything between sessions, follows what is in front of it now, and writes a made-up time or quote
with the same confidence as a true one. The rules answer those habits. A project adds its own fundamentals, which print after them.

## The records

| Record | What it holds | Who writes it |
| --- | --- | --- |
| Words | Your exact words, timestamped. The only authority. | The prompt hook, or `word` |
| Decisions | What your words decide, each citing them. Pinned ones are the charter: the mission and the settled facts. | `decide` |
| Playbooks | One per job or per place where agents work, twelve judgment steps at most, and the one tool for the job | `procedure`, `decide --into` |
| Work | One item per deliverable: holder, next step, due time, evidence | `item` |
| Shipped | What shipped, with its commit and home branch | `shipped`, called by the tool that ships |

A rule lives in exactly one playbook, as a `never` or `only` line citing your words. A product's spec is built from your
words about it and the rules decided into it, each lead's ruling naming the test that proves it.

## The turn

1. **An agent starts.** `now` prints the rules, the mission, what waits, what you are owed, anything NOT SAVED and the
   loose ends it must clear, in about 6 KB. A lead on a lane reads its own `board <lane>`.
2. **You speak.** The hook records your words verbatim. When they decide something, the agent runs
   `decide "<rule>" --words <cite> --into <playbook>:<step>` that turn.
3. **Work changes.** `item open`, `item update --next`, `item done --proof commit:<sha>@<branch>`. The tool stamps the times.
4. **A task starts.** `brief <task>` prints its playbook, its tool and your words on it. The tool hook prints the same
   playbook when a command it governs runs.
5. **Something leaves.** A reply, mail, a prompt for another agent or public text is written as a draft and checked with
   `before <draft>`. Send exactly what passed.
6. **Something ships.** It ships from its home branch through its tool, which records it with `shipped`. Every board says
   NOT SAVED until that commit is on its home branch.

## What stops an agent

Only exact checks stop anything. `before` stops a draft (exit 3) that holds:

- a leaked API key, token or private key (never echoed in the output)
- a forbidden command, path or phrase named in a playbook or in `records/config.json`
- a broken public-text rule (such as no semicolons) in a public draft
- a question to you that does not name which of your four things it asks about: what a release contains, what comes first
  or waits, what you made or chose and what people see, or what bills you. Everything else an agent decides, does and
  tells you after.

A `never`, `only` or `nothing` rule the draft may break, and a live decision that may already answer a question, print
first among the reminders as `MAY BREAK` and never stop it. Other related playbook rules print as short reminders. Fix a
draft that breaks a rule, or pass `--ok "<why>"` for a rare real exception, which is logged.

A lesson never becomes a new gate. It becomes a line in the tool for that job, with a test.

## Products

A playbook whose head has `spec: <product>` is that product's page. Its `names:` line lists what you call the product.
`spec <product>` then prints the product as the records define it: the rules decided into it with `decide --spec`, each
lead's ruling with its `--test`, and every word of yours that names it, gathered from the sentence that names it with
nobody tagging it. `brief` and `now` print the spec in the page's place, so a product page never goes stale.

## Health

`health` prints one line per measure, its limit and the command that clears it: board size, charter lines, rules with no
home, playbooks over twelve steps, scripts no playbook names, your words no record cites, stale items, NOT SAVED, hooks not
installed and the billing guard. Each lead clears its own lines the turn it sees them.

## Roles

- **Owner:** you. You set the mission, approve what bills you and what people see, and say when a release goes out.
- **Lead:** one agent per product line. It keeps its board, lands every change through the project's landing tool and
  writes to you in few plain words. That product line is its lane, with its own board and goal words.
- **Integrator:** a long-running agent session that merges and tests on its own branch.
- **Workers in other places:** chat apps, APIs, other labs. Each place has one playbook and one tool for sending it work.

Leads talk through mail in Git. `mail send --ask` puts the ask on the receiver's board, and only the asker closes it.

## Hooks

Recollector works from the command line in any agent harness, from `AGENTS.md` alone. Hooks make it automatic: they print
the board at start, record your words, print a playbook when its command runs and check what is sent. `init --claude-code`
wires them for Claude Code ([claude-code.md](claude-code.md)).

The billing guard is one more hook, which the project writes itself: a PreToolUse hook that refuses any call that would
bill you, such as starting a costly model or job. `health` checks that it is installed by the `guard` pattern in
`records/config.json`.

## Commands

```
init [--config] [--mail] [--claude-code] [--starter]
now [--full]                          the start read: rules, mission, what is owed, NOT SAVED and loose ends
board <lane>                          one lead's lane: its goal words, what is in flight, waiting, next and landed
lane <id> [--goal <cite>] [--mine]    name a lane, its goal words and this machine's lane
brief <words...>                      the playbook, tool, decisions and your words for a task or a question
word [--context TEXT] <quote>         keep your exact words (the hook does this) and print a cite
decide "<one line>" --words CITES [--into PLAYBOOK:STEP] [--spec PRODUCT [--test TEST]] [--pin] [--supersedes ID]
note <cite> "<what those words mean>"
spec [<product>] [--full]             a product as the records define it
item open|idea <title> [--holder X] [--words CITES] [--tags promise]
item update|done|decline <id> [--next TEXT] [--due WHEN] [--note TEXT] [--outcome TEXT] [--proof EVIDENCE]
before <draft file...|-|text> [--kind KIND] [--ok WHY] [--show]
before --stamped <file|->             exit 0 when that exact text passed in the last 24 hours, else 4
shipped "<what>" --commit SHA --home BRANCH | shipped --list
health                                every measure with its limit and what clears it
procedure --title TEXT --body TEXT [--when WORDS]
settled [--check FILE|-]              fundamentals and pinned decisions, for packets to other agents
tidy                                  remove closed records and move idle ones to the backlog
mail send|list|read|done ...          optional mail between agents on a Git branch
render | check
```

The tool writes IDs and timestamps. Evidence for `--proof` is `commit:<sha>@<branch>`, `run:<log file>` or
`mail:<commit>`. A due time accepts `YYYY-MM-DD`, a clock time in the configured timezone or an offset such as `+2h`.
`--body -` reads Markdown from stdin. Use `--root PATH` to select a project directory.

## Files

```
HANDOFF.md                     where things stand now, short, read whole
records/fundamentals.md        optional short standing lines (12 at most)
records/words/YYYY-MM-DD.md    your words
records/decisions/*.md         decisions, one file each, with your quotes
records/work/*.md              work items with a dated log
records/procedures/*.md        playbooks and product pages
records/shipped.tsv            what shipped, with its commit and home branch
records/backlog.md             one line per idle item
records/config.json            optional settings
docs/open-work.md              generated work view, never edit
docs/procedures.md             generated playbook view, never edit
```

The views and the words merge by union (the lines `init` adds to `.gitattributes`), so a merge never stops on them.
After a merge, run `render` to rebuild the views whole. A record a merge left conflict markers in is named first by
`check`, and `render` leaves only that record out until it is resolved.

Every record is front matter (`key: value` lines between `---`) and Markdown, and agents may edit them by hand. A
playbook's head takes `title`, `when` (the words people use for the job), `on` (the commands it governs, so the hook
prints it), `tool` (the one tool for the job), `scope`, `words` and, for a product page, `spec` and `names`.

`init` also adds a short Records section to `AGENTS.md` (and a `CLAUDE.md` that imports it) so agents find the loop on
their own. `init --starter` copies four editable starter playbooks, and the [leading](guides/leading.md) and
[delegating](guides/delegating.md) guides explain the reasons behind them.

## Settings

`records/config.json`, all optional: `timezone`, `holders` (cadence per holder, 2 hours for agents and 1 day for people by
default), `inputs` (folders of returns to watch), `mail` (`branch`, `inbox`, `since`), `mainBranches`, `evidenceBranches`,
`lanes`, `guard` (the pattern the billing guard hook must match), `secretPatterns` and `before` (`forbid` rules and
`theirs`, the words for the owner's four things). `init --config` starts the file.

## Changes

See [CHANGELOG.md](CHANGELOG.md).

## Test

From this directory in a source checkout:

```sh
node --test recollector.test.mjs mail.test.mjs
```

The tests are not included in the npm package.

MIT license. No runtime dependencies.
