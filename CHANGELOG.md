# Changelog

## 1.0.0 (2026-12-03)

- First stable release out of alpha.
- `before` stops (exit 3) only when a draft breaks a rule instead of matching topic words, and shows other related procedure rules as short non-blocking reminders.
- Built-in secret detection stops outgoing drafts containing common API key, token, or private key shapes (plus custom `secretPatterns` in `records/config.json`) without printing the secret.
- Literal forbidden commands, paths, and phrases in procedures (backticked literals governed by `never`, `no`, `do not`, or `must not`, quoted examples after `never ... such as "..."`, and `before.forbid` in `records/config.json`) stop positive instructions while ignoring negations and rule discussions.
- Public-text rules (such as no semicolons and forbidden phrases) apply only to public drafts and ignore fenced code blocks, inline code, URLs, and HTML entities.
- Questions (`?`) directed to the person, including short follow-up questions referring to the previous sentence, are checked against live cited or pinned decisions by concept coverage and stop with the answering decision when already settled.
- Draft kinds (`message`, `mail`, `packet`, `brief`, `public`, `general`) are detected from file paths and headings or passed with `--kind`, and procedures accept `scope:` in front matter.
- Prose rule matching preserves the governing verb and object across coordinated `or`, `that`, and target clauses, keeps prepositional phrases intact, and recognizes restrictive restatements (`Only ...`), refusal verbs, historical actors, `FUNDAMENTALS:` lines, and quoted user words.
- `--ok "<why>"` logs waived rule IDs alongside the reason, and `now --full` summarizes stops and waivers per procedure.
- Parked-work warnings fire only when a positive action clause names a parked item directly (matching its rare title stems rather than common shared words or tags).
- `item update` prints a single confirmation line with the item ID and what changed instead of unrelated words records (`item open` still prints matching words).
- `decide` prints its new decision ID on the last line of output, after any `SAME TOPIC` and `NEAR` listings.
- `brief` narrows noisy queries to actionable matching decisions and prints a remaining count only when additional title or topic matches exist (`--full` shows more).
- Lazy timezone initialization speeds up `before` and commands that do not format timestamps.

## 0.4.0 (2026-11-30)

- Plain-Markdown record store in Git (`words`, `decisions`, `work`, `procedures`, `HANDOFF.md`), one-screen `now`, `brief`, `before` stamping, `tidy`, `settled`, fundamentals, starter procedures, optional team `mail` with wipe alarm and restore, and optional Claude Code hooks.
