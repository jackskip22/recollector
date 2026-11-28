# recollector

A trio of big docs read in pieces, plus one short hand-off doc read whole at every start and after every compaction, and an optional team mail system — all plain Markdown files in Git, for any agent (not only coding):

1. **`docs/intent.md`** (`records/words/` + `records/intent/`) — The person's own words, only what is needed and abridged with … where cut, plus small agent notes on what each settles (including standing principles with `kind: principle`).
2. **`docs/open-work.md`** (`records/work/`) — Live tasks, who holds each, where it stands, what is next, and when it closes.
3. **`docs/procedures.md`** (`records/procedures/`) — How-to recipes followed before an action. Fix mistakes by updating the procedure, not by adding a separate lessons log.
4. **`HANDOFF.md`** (outside the tool) — One short page (who is who, where things are, the three things that matter now, how to start) read whole at every start and after every compaction. The tool never parses, ranks, or renders it.

Optional: team mail (`mail.mjs`) on its own orphan Git branch so different assistants can message each other with no working-tree conflicts, plus optional append-only logs configured in `records/config.json`.

Everything ships with sensible defaults and bends to your workflow in `records/config.json` (areas, statuses, view paths, append-only logs, mail folder, and wipe-alarm thresholds).

## Two-minute start

Tell your agent: "set up recollector here" — or run:

```bash
npx recollector init
```

That creates `records/` (`words/`, `intent/`, `work/`, `procedures/`), writes `records/config.json` with one `general` area and your system timezone, creates a short `HANDOFF.md` template if missing, and appends a `## Records` section to `AGENTS.md` telling every agent to read `HANDOFF.md` whole at every start and after every compaction (idempotent, never touching existing text). Pass `--mail` to enable team mail and add the optional wipe-guard workflow (`.github/workflows/recollector-mail-guard.yml`).

Then record words, intent, procedures, and work, render the three docs, and query:

```bash
recollector word --tags pricing "keep the free tier unlimited, charge for team sync"
recollector intent --area general --kind principle --title "Free tier stays unlimited" --words 2026-11-28#w-20261128-01 --tags pricing
recollector procedure --title "Publish a newsletter" --when "publishing, sending a weekly issue" --body "1. Check links. 2. Send draft to owner."
recollector item open --area general --title "Launch team sync" --holder "lead" --next "confirm pricing page" --done-when "live"
recollector render
recollector now
recollector brief publish newsletter
recollector check
```

Every timestamp comes from the system clock. Manual or future timestamps are refused.

## Plain-file protocol (no CLI required)

Assistants with only file access (such as a GitHub connector with no shell) use the exact same files directly. The CLI is a convenience over plain files, never required:

```
HANDOFF.md                        # Short hand-off read whole at every start and after every compaction
docs/intent.md                    # Generated from records/intent/
docs/open-work.md                 # Generated from records/work/
docs/procedures.md                # Generated from records/procedures/
records/
  config.json                     # Project settings (areas, statuses, views, logs, optional mail)
  words/<YYYY-MM-DD>.md           # The person's quotes by date, abridged with … (append-only)
  intent/<area>/<name>.md         # One intent entry, decline, or principle per file
  work/<name>.md                  # One work item per file with a dated ## Log
  procedures/<name>.md            # One action recipe per file
```

Every record uses single-line `key: value` front matter between `---` lines and comma-separated lists (no YAML parser needed):

- **Words** (`records/words/<YYYY-MM-DD>.md`): front matter `date`, then `## <id>`, `time:`, `tags:`, and `> quote`.
- **Intent** (`records/intent/<area>/<name>.md`): `title`, `kind` (`intent`, `declined`, or `principle`), `status` (`live`, `superseded`, or `expired`), `since`, `words`, `supersedes`, `superseded_by`, `tags` (`id`, `area`, `kind`, and `status` default from the file path when omitted).
- **Work** (`records/work/<name>.md`): `title`, `status` (`running`, `waiting on the owner`, `blocked`, `queued`, `done`, `declined`, `parked`), `holder`, `where`, `next`, `done_when`, `updated`, `tags`, plus a `## Log` section.
- **Procedures** (`records/procedures/<name>.md`): `title`, `when`, `updated`, `words`, `tags`, followed by the steps in Markdown.

### Plain-file mail protocol (`mail` branch)

- Messages live on an orphan Git branch (`mail` by default), separated from work branches.
- One inbox folder per agent: `mail/<recipient>/<YYYYMMDDTHHMMSSZ>-<from>-<topic>.md` (any plain `.md` file in `mail/<recipient>/` is read).
- To mark a message done, move it to `mail/<recipient>/done/<filename>`.
- To clean up old mail intentionally, delete the files and append one line to `mail/CLEANUPS.md` in the same commit (`- <UTC> | who: <name> | removed: <N> | why: <reason>`).
- If an unrecorded bulk deletion happens without a `CLEANUPS.md` line, the alarm flags it and the optional guard workflow writes `mail/<recipient>/ALERT.md` into every inbox so every agent sees it on its next read.

## Commands

- **`recollector init [--mail]`** — Creates `records/`, `records/config.json`, `HANDOFF.md` (if missing), and the `## Records` section in `AGENTS.md`. With `--mail`, enables the mail add-on and writes `.github/workflows/recollector-mail-guard.yml`.
- **`recollector brief [--all] [--limit N] [--full] <words...>`** — Ranked lookup across procedures, live intent (including principles and declines), open work, the person's words, and any configured append-only logs. Action queries rank matching procedures first, then intent, then open work. Caps at 25 lines by default (`--all` includes history).
- **`recollector now [--days N] [--full]`** — One-screen restart view showing any active mail wipe alert first, then standing principles, items waiting on the owner, blocked items, running items grouped by holder, and the last two days of owner words.
- **`recollector word` / `intent` / `item` / `procedure`** — Record the person's words, abridged to what is needed (`word`), create, supersede, or expire intent and principles (`intent`), open, move, or close tasks (`item`), and add or update procedures (`procedure`).
- **`recollector check [--strict]`** — Validates front matter, dates, citations, and links, rejects active work items without a holder, warns on running items silent over 24 hours, warns on live intent lacking words, and flags procedures naming a file or tool that no longer exists.
- **`recollector render [--check]`** — Generates `docs/intent.md`, `docs/open-work.md`, and `docs/procedures.md` from `records/`, each with a top banner stating it is generated.

## Optional mail add-on (`mail.mjs`)

Core never loads `mail.mjs` unless `records/config.json` enables `mail.enabled: true`. All CLI mail commands use Git plumbing with a temporary index, touching no working tree:

```bash
recollector mail send reviewer notes.md "draft review"
recollector mail list reviewer --since 20261128T000000Z
recollector mail read mail/reviewer/20261128T061500Z-lead-draft-review.md
recollector mail done mail/reviewer/20261128T061500Z-lead-draft-review.md
recollector mail clean --done --older-than 14 --why "weekly archive cleanup"
recollector mail check
recollector mail restore <commit-sha>
```

Any commit removing more than the configured threshold of mail files (default: a quarter of the files or 20 files, whichever is smaller) without a `mail/CLEANUPS.md` line in the same commit raises an `ALERT` in `recollector now`, `recollector mail list`, and `recollector mail check` (exit code 2). Pass `--write-alerts` to `mail check` to drop `ALERT.md` into every inbox. `recollector mail restore <commit>` puts the exact files back in one commit, clears `ALERT.md`, and logs the restore in `mail/CLEANUPS.md`.

## Testing

```bash
node --test recollector.test.mjs
```

## License

MIT
