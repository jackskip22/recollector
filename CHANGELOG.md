# Changelog

## 2.1.0 (2026-12-09)

- `recollector reconcile` finds what slipped through, without anyone asking: open items whose branch is already home
  (merged, copied in or named in a home commit), finished branches with work no home holds and no item names, filed
  returns whose ideas no item names, a live decision a newer one may replace, and links to decisions that do not exist.
  The Claude Code hook refreshes it in the background when the saved run is over 15 minutes old, `now` prints it, and the
  board shows its count every turn. `homeBranches` and `reconcile` in `records/config.json` set where work lands and what
  counts as product.
- A procedure is a concise summary of how a job is done. `decide` never pastes a decision into a procedure, and the
  prompts that pushed every correction into another procedure sentence are gone.
- Two live decisions on one topic are no longer a loose end each: most are both true. `reconcile` lists the close ones.
- `decide --supersedes` resolves a cut-off id to the one decision it starts and refuses one that names none, so an old
  decision never stays live unseen. `--spec a,b` is a list.
- `item done` needs `--outcome`: the LANDED log keeps what the work did.
- A decision keeps every cited quote when its body is replaced, so the words behind it never drop out.
- `decide --spec` names a product page and refuses a rule written into it.
- An item's next is no longer called done because a status word (LANE, FINISHED) or a bare version such as 9.0 appears
  in a LANDED line.
- A `never` in a procedure step tied to a path the step names (`tools/witnesses/` ... never `node --test`) stops only
  drafts that name that path.
- `owed` always prints each rule's id, so a long rule can still be named.
- `reconcile` counts a return's ideas and next steps, not the checks it could not run: those are the lander's to run.

## 2.0.0 (2026-12-08)

- `recollector orders` lists the person's requests no item, decision or note holds, and `now` prints them. `recollector owed`
  lists product rules no test checks yet, marked OWED in specs and briefs.
- Every hook path stays fast on large records: `hook start`, `hook prompt`, `board sync` and `now` run in about a second
  to two and a half seconds where 1.x could take minutes.
- `before` prints the steps and decisions a draft touches, focused on its sentences, and warns about a figure in
  `decide --words` that the person never said.
- The cite check never stops a correct draft: a quote clipped with `...`, an approximate time and a label quoted from a
  record all pass, and a spec keeps each quote's cite whole.
- Shared zips sent twice or rebuilt are caught before they go.

### Also in 2.0.0

- Recollector is now one small core with zero dependencies (`core.mjs`) and plug-ins you turn on: `claude-code` (hooks),
  `mail` (team mail), `billing-guard`, `packets`, `deploy-notes` and `budgets`. The core never imports a plug-in.
- Five records (words, decisions, procedures, specs, work) and five verbs (`brief`, `before`, `decide`, `item`, `board`).
- `init` turns the billing guard on by default and says so. It refuses starting a Fable session or any session at
  `xhigh` or `max` effort and allows Sonnet and Opus at `medium` or `high`.
- `board` puts YOUR MOVES first, and shows `STALE` for items past due or quiet too long and `PROOF ON BRANCH: close it`
  for an open item whose proof commit is already home.
- `packets` counts a packet as launched five minutes after the person next writes, never at the send time, and counts a
  shared zip as on their machine once they have written after it was sent.
- `shipped` in a shallow clone deepens the home branch before it calls a commit NOT SAVED, and `shipped --list` stamps
  the rows that are now home.
- The README is written for someone new to the tool.

## 1.2.0 (2026-12-06)

- Recollector's seven rules print first in every project, each carried by something the tool runs.
- `decide --into <playbook>:<step>` writes a rule into the playbook step it governs, and a rule whose words change is rewritten there.
- A cite that names no recorded words is refused.
- `item done --proof` checks the evidence: a commit on its branch, a passing log or a sent mail.
- `shipped` records what shipped with its commit and home branch, and every board shows NOT SAVED until that commit is home.
- `health` prints one line per measure with its limit and the command that clears it, including hooks that have not run and a missing billing guard (`guard` in `records/config.json`).
- The owner's words go to the lane of the lead they were sent to, and a board lists only its own lane's words.
- A command run three times prints a note to make it a tool, the same in every project.
- `mail send` writes its own header, and `--ask` puts the ask on the receiver's board.
- `tidy` moves ideas to the backlog as one line with their cites.
- `before` stops only on what it can check exactly: a secret, a forbidden literal (a backticked command, path or quoted phrase a rule says never), a public-text rule, and a question to the person that names none of their four things (what a release contains, what comes first or waits, what they made or chose and what people see, what bills them). A project can name its own words for the four in `before.theirs` in `records/config.json`.
- A prose rule the draft may break, and a live decision that may already answer a question, print first among the reminders as `MAY BREAK` and never stop the draft.
- `decide --spec <product>` makes a rule part of what a product is, and a lead's ruling with no words of the person names its test with `--test`. `spec <product>` prints the product generated from those rules, the rulings with their tests and the person's words tagged with it, newest first and at most 4 KB (`--full` for all). `spec` alone lists the products.
- A product page's `names:` line lists what the person calls the product. `spec` then gathers every word of theirs that says one of those names, from the sentence that names it, with nobody tagging it. An upload's message is left out.
- A product page with `spec: <product>` in its head is a pointer: `brief`, `now` and the hooks print the generated spec in its place, never a hand-kept body that goes stale.
- A record a merge left conflict markers in is named first by `check` with its file and line, and `render` leaves only that record out of the views instead of refusing them all.
- `check` says when `.gitattributes` lacks the union merge lines for the views and the words, and `init` adds them to a project made before them. After a merge, `render` rebuilds the views whole.
- `now` folds the owner's uncited words over a day old into one line with the command that lists them, so the fresh loose ends stay on top.
- The README's quick start shows `init --claude-code`, and it explains lanes, the billing guard and merges of the generated views.

## 1.1.0 (2026-12-04)

- Procedures fire at the moment of action. A procedure's `on:` front matter (`procedure --on "cmd, /regex/"`) names the
  commands it governs. `hook pre`, a PreToolUse hook on Bash and MCP tools, prints its steps just before such a command
  runs, and `before` prints them for a draft that names one. Nothing refuses. Built after a rule the records already held
  (broad context on every Anthropic API call) was not in front of the agent when it sent three packets.
- Lane boards: `lane <id>` defines a lane (name, matching words, the person's goal words quoted verbatim), `board [lane]`
  shows its goal words, newest words, what is in flight, waiting, next and landed, and what the tool hook logged. Work
  items take `lane` and `order`. `item done` on a lane item appends to `records/lanes/landed.tsv`.
- `hook start` with a lane prints the fundamentals, the mission and the compact board within the harness's output budget.
  `hook prompt` shows the board when the person asks how the work goes, and one line otherwise. `hook tool` logs a lane's
  events, deduplicated within the hour.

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
