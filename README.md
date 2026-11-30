# Recollector

Shared memory for AI agents, in plain Markdown in Git. It speaks at the three moments an agent acts without looking.

```sh
npx recollector init     # once per project, Node 22 or later
npx recollector now      # at every start and after every context reset
```

The person never reads the records. The agents keep them.

## What it keeps

- **Words.** The person's exact words, timestamped. Their words are the intent. An agent adds one line saying what a word decides.
- **Work.** Every open thing has a holder and a clock.
- **Procedures.** How a recurring task is done. A lesson becomes a step.
- **Hand-off.** `HANDOFF.md`, short, read whole.

## The three moments

`init` writes Claude Code hooks into `.claude/settings.json`. Any other harness can call the same commands.

1. **Start, and every context reset:** `hook start` prints the clock, the hand-off, the standing words and what to act on. It is `now`.
2. **Every message from the person:** `hook prompt` records it verbatim, then prints what the records hold on it: the standing
   words it touches, the procedure it names, the names in it, and their earlier words. Act from that, never from memory.
3. **The last message** (off by default, `init --stop`): `hook stop` sends a line back once if it doubts a standing word.

Without hooks, run `now` and `word "<their exact words>"` yourself.

## A word's life

```
## w-20261130-2053124f
time: 2026-11-30 20:53 AWST
note: Every major browser supports JPEG XL
standing: true
supersedes: 2026-11-17#w-20261117-40

> every major browser supports it, never rehash this
```

- `note <cite> "<what it decides>"` writes the note. The quote is never edited.
- `--standing` settles it: it prints in `now` and `settled` until a newer word carries `--supersedes <cite>`. Keep under 20.
- A word with no note and no record citing it is a loose end for two days, then is found only by `ask` and `brief`.

## Commands

```
init [--config] [--mail] [--stop]
now [--full]                        the hand-off, the standing words, what to do now
word [--note TEXT] [--standing] [--supersedes CITE] <quote>
note <cite> <what it decides> [--standing] [--supersedes CITE]
ask <words...>                      what the person already said about it
brief <words...>                    the procedure and records for a task
settled [--check FILE|-]            the standing words, and a draft checked against them
item open|idea <title> [--holder X] [--words CITES]
item update|done|decline <id> [--next TEXT] [--due 17:30|+2h|DATE] [--note TEXT]
who                                 each holder, last seen, what it holds
move <from> <to>                    hand over every open item
procedure --title TEXT --body TEXT [--when WORDS]
hook start|prompt|stop              called by the harness
render | check | sync
mail send|list|read|done            optional mail between agents on a Git branch
```

The tool writes ids and timestamps. `--body -` reads Markdown from stdin. `settled` heads every packet sent to another agent.

## Files

```
HANDOFF.md                     where things stand now
records/words/YYYY-MM-DD.md    the person's words and their notes
records/work/*.md              work items with a dated log
records/procedures/*.md        how-tos
records/config.json            optional settings
docs/*.md                      generated views, never edit
```

Every record is plain text and agents may edit it by hand. Header lines of a word go above its quote.

## Two writers

Word ids come from the clock plus two random characters, so two clones never share one. `init` marks the words files and the
generated views `merge=union` in `.gitattributes`: appends from both sides are kept and a view never conflicts. `sync` fetches,
merges, regenerates the views and pushes.

## Settings

`records/config.json`, all optional: `timezone`, `holders`, `inputs`, `mail`, `mainBranches`, `evidenceBranches`, `views`,
`logs`, `hookSkip` (patterns for automated prompts that are not the person's words).

## Test

```sh
node --test recollector.test.mjs
```

MIT license. Two files, no dependencies.
