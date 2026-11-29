# Recollector

Memory for AI agents that work for people: what the user said and decided, the open work, how to do recurring tasks, and a
one-page hand-off, kept as plain Markdown in Git. Any agent, or a person, can pick up where the last one stopped.

The loop:

- When you start, and after any reset of your context, run `recollector now`. It prints the hand-off, the live work and
  the loose ends.
- Before a task, `recollector brief <the task>` prints its how-to and the records that touch it. Before you ask the user
  anything, `recollector ask <the question>` prints what they already said about it.
- When the user says something that matters, `word` keeps their exact words, `intent` what it decides and `item` anything to
  do. Ideas and findings from anywhere, other agents included, go the same way: work, a note, or a recorded no with its reason.
- When something goes wrong, fix the how-to it came from with `procedure`.
- Only the user's own recorded words count as their approval. Keep the records short and true.

Loose ends are lines to act on the same turn. Nothing blocks:

- the user's words from the last day that no record cites
- dated folders of reports or findings (the `inputs` setting) that no work item or intent names
- parked work that cites none of the user's words
- branches named on live work that no main branch contains (`mainBranches`)
- running work nobody touched for `looseAfterHours`

## Get started

Use Node 22 or later. Run these commands from your project directory.

```sh
npx recollector init
npx recollector word "keep the free tier unlimited ... charge for team sync"
npx recollector intent --title "Keep the free tier unlimited"
npx recollector item open "Launch team sync"
npx recollector procedure --title "Send the newsletter" --body - <<'STEPS'
1. Check the links.
2. Send the draft to the editor.
STEPS
npx recollector render
npx recollector brief send newsletter
```

Use `...` to mark omitted text in a quote. Keep the original wording and the reason for the decision. `word` prints a citation you can pass to `intent --words` or `procedure --words`. Use `word --` before a quote that begins with a flag.

`init` creates the record folders, a `HANDOFF.md` template, a Records section in `AGENTS.md`, and a `CLAUDE.md` that imports `AGENTS.md` when there is none. Agents load `AGENTS.md` on their own, so it holds the pointer to the records and the few rules every agent must always follow, one line each. Everything else lives in the records. Use `init --config` to write optional settings or `init --mail` to enable Git mail.

## Read and update the records

| Command | What it does |
| --- | --- |
| `brief <words...>` | Searches every kind of live record, recorded quotes, and configured logs. Ranks text matches, then newest first. A procedure matching every search term comes first. The first matching procedure shows all its steps. Use `--all` for history or `--full` for every matching body. |
| `now` | Shows principles, open work, recent quotes, and any enabled mail alerts. Use `--full` for more detail. |
| `intent --title TEXT` | Records a decision. Add citations with `--words`, replace earlier intent with `--supersedes`, or edit an existing entry with `--update --name ID`. Use `--area` to select an area. |
| `item open <title>` | Creates a work item with status `open`. Use any status, area, or holder. Add `--where`, `--next`, or `--done-when` as you need them. |
| `item update <id>` | Changes the named fields and appends a log entry. `item done` and `item decline` can include `--outcome`. |
| `procedure --title TEXT --body TEXT` | Records a how-to. Add `--when` for the words you use to find it. `procedure update <id>` changes the fields you give it. |
| `check` | Prints warnings about record problems and missing references. |
| `render` | Regenerates the views from the records. Use `--check` to see if a view needs updating. |
| `sync` | Fetches the branch, merges records, regenerates views, and pushes. |

The tool supplies IDs and timestamps. Pass `--tags` or `--context` where useful. Use `--body -` to read Markdown from standard input.

## Work with another writer

Make changes under `records/`, then run `npx recollector sync`. It uses your branch's upstream or `origin` and the current branch name. Set `--remote` or `--branch` to choose a target. Sync commits record files and their views. It regenerates the views from the merged records, including when Git reports a conflict in a view. If both writers change the same source and Git cannot merge it, resolve the source conflict in Git and run `sync` again.

## Edit the files directly

| File | What belongs there |
| --- | --- |
| `HANDOFF.md` | How to start, who is doing what, and the immediate priorities. |
| `records/words/YYYY-MM-DD.md` | Daily quotes. Use `date` in the header. Each `## <id>` entry contains `time`, optional `tags` and `context`, and the text as a Markdown block quote. |
| `records/intent/<area>/<name>.md` | A decision, principle, or decline. Use `title`, with optional `kind`, `status`, `words`, `supersedes`, `tags`, and Markdown notes. |
| `records/work/<name>.md` | A work item. Use `title`, with optional `status`, `holder`, `where`, `next`, `done_when`, and a dated `## Log`. |
| `records/procedures/<name>.md` | A `title` and Markdown steps. Add `when`, `words`, or `tags` as needed. |
| `docs/intent.md`, `docs/open-work.md`, `docs/procedures.md` | Generated views. Edit their source records. |

Put metadata in single-line `key: value` fields between `---` lines. Use commas in list fields. If you use the CLI, copy its citations and timestamps into any related records.

## Optional settings

`records/config.json` can set `timezone`, `mainBranches`, `looseAfterHours` (default 24), `inputs` (folders of dated
returns or reports to watch, as `[{"dir": "returns", "label": "return"}]`) and `inputsWithinDays` (default 3).

Use `records/config.json` to set an IANA `timezone`, a display `tzLabel`, a different `recordsDir`, or a `handoff` file other than `HANDOFF.md`. `recollector now` prints the handoff first, so one command after a restart or a compaction gives the state and the live list. `areas` and `statuses` can list project terms. To change the displayed views, set `views` entries with `id`, `type` (`intent`, `work`, or `procedures`), `path`, `title`, and optional `intro` and `sections`.

To include a log in `brief`, add an entry to `logs`. Use `path`, `label`, and `tag`. Set `format` to `numbered` for a numbered Markdown log, or omit it for tab-separated rows. `latestOnly` keeps the newest row for each first-column key. `archiveOnly` shows a log with `brief --all`.

## Optional Git mail

Run `git init` if the project is new, then run `npx recollector init --mail`. Mail lives on a separate branch named `mail` by default. In `records/config.json`, `mail` can set `branch`, `remote`, `folder`, `alarmFraction`, and `alarmMaxFiles`.

```sh
npx recollector mail send editor "Draft ready" --from writer --body "The draft is ready."
npx recollector mail list editor
```

Copy the message path from the list into `mail read` or `mail done`. With file-only access, write messages under `mail/<recipient>/` and move read messages to that inbox's `done/` folder.

`mail clean` records bulk cleanup in `mail/CLEANUPS.md`. A bulk deletion without a cleanup entry triggers `mail check` and the optional guard workflow. Use `mail restore <commit>` to restore the files from the named deletion.

## Test

```sh
node --test recollector.test.mjs
```

MIT license.
