# recollector

An early alpha. A minimal, zero-dependency Node 22 intent and open-work record system for agent leads.

Long prose status files drift across branches and hide standing decisions when a lead plans the next task. `recollector` keeps the owner's words, standing decisions, and work items as plain Markdown files with small `key: value` front matter blocks inside Git.

## Two-minute start

Tell your agent: "set up recollector here" — or run:

```bash
npx recollector init
```

That creates `records/config.json` with one `general` area and your system timezone, creates the `records/` folders, and appends a short `## Records` section to `AGENTS.md` (idempotent, never touching existing text).

Then record words, decide, track work, and query:

```bash
recollector word --tags billing "keep the free tier unlimited, charge for team sync"
recollector decide --area general --title "Free tier stays unlimited" --words 2026-11-28#w-20261128-01 --tags billing
recollector item open --area general --title "Ship team sync billing" --holder "lead" --next "wire checkout" --done-when "live in production"
recollector render
recollector now
recollector brief billing
recollector check
```

Every timestamp comes from the system clock. Manual or future timestamps are refused.

## Commands

- **`recollector init [--mail]`** — Initializes `records/`, writes a minimal `records/config.json`, and appends the `## Records` instructions to `AGENTS.md`. Pass `--mail` to enable the optional Git mail add-on.
- **`recollector brief [--all] [--limit N] [--full] <words...>`** — Ranked lookup across live decisions, declines, open work, and owner words. Tag and title matches outrank body matches, and recent entries outrank older ones. Prints at most 25 lines by default (`--all` includes superseded, expired, and closed history). Run this before planning any work.
- **`recollector now [--days N] [--full]`** — One-screen restart view showing items waiting on the owner first, then blocked items, then running items grouped by holder, then the last two days of owner words.
- **`recollector word` / `decide` / `item`** — Append verbatim owner quotes (`word`), create, supersede, or expire decisions (`decide`), and open, move, or close work items (`item`). Superseding marks the old file `status: superseded` instead of deleting it. Closing a work item logs the outcome and keeps the file.
- **`recollector check [--strict]`** — Validates front matter, dates, citations, and links, rejects active work items without a holder, warns on running items silent over 24 hours, and warns on live decisions lacking owner words.
- **`recollector render [--check]`** — Writes short generated Markdown views of live records, each starting with a banner stating that it is generated and how to edit it.

## Optional mail add-on (`mail.mjs`)

For teams coordinating multiple agents through Git, enable the optional mail add-on with `recollector init --mail`. The core never loads `mail.mjs` unless `records/config.json` enables it.

Messages live on an orphan Git branch (`mail` by default), separated from work branches, with one inbox per agent (`mail/<name>/<UTC>-<from>-<topic>.md`). Reads and writes use Git plumbing with a temporary index, touching no working tree:

```bash
recollector mail send reviewer notes.md "cache review"
recollector mail list reviewer --since 20261128T000000Z
recollector mail read mail/reviewer/20261128T061500Z-lead-cache-review.md
recollector mail done mail/reviewer/20261128T061500Z-lead-cache-review.md
```

## File format

Every record is plain Markdown with single-line `key: value` front matter between `---` lines and comma-separated lists. No YAML parser or third-party package is needed.

```
records/
  config.json                     # Project settings (areas, timezone, views, optional mail)
  words/<YYYY-MM-DD>.md           # Verbatim owner words by date (append-only)
  decisions/<area>/<name>.md      # One decision or decline per file
  work/<name>.md                  # One work item per file with a dated ## Log
```

- **Decision fields**: `id`, `title`, `area`, `kind` (`decision` or `declined`), `status` (`live`, `superseded`, or `expired`), `since`, `updated`, `words`, `supersedes`, `superseded_by`, `tags`, `view`, `section`, `status_inferred`.
- **Work item fields**: `id`, `title`, `area`, `status` (`running`, `waiting on the owner`, `blocked`, `queued`, `done`, `declined`, `parked`), `holder`, `where`, `next`, `done_when`, `updated`, `tags`, `view`, `section`, `status_inferred`.

## Testing

```bash
node --test recollector.test.mjs
```

## License

MIT
