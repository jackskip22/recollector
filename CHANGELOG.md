# Changelog

## 4.1.0 (2026-12-24)

Jobs for other agents: `job start`, `give`, `take`, `tell`, `answer`, `say`, and `jobs`.

- Starting one prints three lines that any agent in any tool on any account can follow. The brief comes from the job's own page, so it is
  the newest.
- A job nobody took after five minutes, and words nobody saw after twenty, stand at the top of the board with what wakes the worker.
- A report carries its branch and commit, and is not accepted as done while they are only on one machine.
- Finished work that is on no branch that goes out is named until it is: Git is asked whether merging it once more would change anything. A
  commit that was replaced and still goes out is named as well.
- A question stands until `job answer`, a finished piece until it is out, a word after that until the lead says something to it. When a job
  goes to somebody else, what was made for it before stays on the list until it is out or replaced.
- What is said is on disk before it is sent, and goes out later when the network or the command ends in the middle.
- Of two that take one job at once, one gets it, and whoever lost a job to another is told.
- Whoever is done sees the next job that was given to them.
- A second reader can say yes or no to a commit. A no stands until a new one.
- Starting work that is nearly the same as a job already running says so.
- `jobs pause` and `resume` for a limit of an account, `jobs --wait` for the background: it ends when one needs you.

Projects: `project start`, `project <id>`, `projects`.

- One short name holds everything: open work, what is kept for later in its order, every message that names it, what went out, its rules.
- New work goes to the project its words name, and says so when they name none or several. A new project takes in the open work that names
  it. An item is in one project and moves with `item update <id> --project <id>`.
- Work that is put off is named with the person's words before anybody begins it.

Plug-in `flaky`, on by default: tests that fail now and then.

- After a test run, each red test that is on the list is named with who has it: go on, don't play it again. A new one: once more, alone, then it is
  real or it is on the list. A log that is only shown, a diff or a build is not read.
- `recollector flaky <test> --red 1/2 --holder <who> "<what its log said>"` puts one there, `--gone` takes it off, `recollector flaky` shows all.
  After a week the board asks for the cure.
- A test whose name speaks of saving, undo, sync, payments and the like is refused: its one red play is the find. `"flaky": {"guards": ["door"]}`
  adds words of your own, `"known": ["known-red.tsv"]` a list of tests that are always red.

Also:

- A message longer than 64 KB, or one that arrives a moment late, is saved. Hooks and `save -` gave up on it with "EAGAIN". A pipe that stays open with
  nobody writing ends after ten seconds.
- A command that ended in an error is read too: a site that refused a download, and a failed test. Claude Code reports those by an event of
  their own. Run `recollector init --claude-code` once more for it.
- `board all` shows every lane, from any lane. A lane's board says how many orders are open on other lanes.
- The board names the branches open work is on and this machine never fetched.
- `save "<words>" --tags a,b` reads options behind words that were given as one text. They were kept as a part of the words.
- The board says when records lie in no commit for half an hour, and what to run.
- A long title makes a name that ends with a whole word.
- **Changed:** `item job`, `item jobs` and `--job` are projects now: `project start`, `projects` and `--project`. Tags written as `job` are still
  read.

## 4.0.0 (2026-12-23)

Smaller, and built so that work cannot get lost. Every piece below is something that really went missing.

What would be forgotten comes first

- `board` opens with what the person asked for and nobody finished. Work that was built and never went out is at the top,
  with its branch and how long it has waited. While an agent works it is told the first one again, once in three hours.
- An order no record holds is named by the person's own words. `item open` links a new item to the order behind it.
- Files the person sent that no record names, and commits that only this machine has.
- `ship "<what>" --to-person` writes down what the person was handed. In Claude Code a sent file is written down by itself.
  A question whether they did it is stopped by `check`.
- `sync` puts back what a merge dropped, and two syncs in one checkout wait for each other. An item closed on one machine and
  changed on another stays open and is named, instead of stopping every later sync. Where two machines set one field of an
  item, or rename it, or open the same one, the log keeps what the other wrote.
- A session starts with one text that fits what Claude Code shows, the unfinished orders in its first lines. Before, a large
  project's start was cut to its first two thousand characters.

Eight commands

- `save`, `about`, `decide`, `item`, `board`, `ship`, `check`, `sync`. An old name says its new one.
- `word` and `note` are `save`. `brief`, `history`, `spec`, `settled`, `parked`, `owed`, `orders` and `procedures` are
  `about`. `procedure` is `decide --procedure`. `job`, `jobs`, `park` and `unpark` are `item`. `lane`, `now` and `today` are
  `board`. `shipped` and `deploy-notes` are `ship`. `before` is `check <draft>`. `push` is `sync`, `render` is
  `sync --local` and `tidy` is `sync --tidy`. `session-start` is `watch start`.
- `burn`, `health`, `budgets`, `integrator` and `worker` are gone, and with them the lists of workers, idle and silent.
- After an update run `npx recollector init` once: it renews the section in `AGENTS.md`.

Plug-ins

- A plug-in of your own is one file named in `records/config.json`. It adds commands, and lines at the start of a session,
  before a command, after it and on the board.
- `walls` is new and on by default: a site that refuses your machines is remembered and named before the next try.
- Plug-in `texts`: the words of an app in several languages beside one main version, with a sheet of only what a translator has to do.
- `mail`, `reconcile` and `deliver` are off until `plugins` lists them. A `mail` block also turns mail on.
- No rule of one team is built in. `before`, `rules` and `platforms` come from `records/config.json`, and the billing guard
  only from `init --billing-guard`.

Every word of the person is saved

- In every session: the transcript's own mark of who typed a message decides. Messages sent while an agent works are read
  too. Words have a lock of their own, held for one line, so no other command delays them.
- Start, compaction and stop say how many typed messages are missing, with the command that puts them back.
- `decide` first shows every word of the person on the topic, newest first, and the live decisions on it.

Fewer and better reminders

- A decision comes up only when it is plainly the subject, once a session, in one line.
- A step that names a script comes up when that script runs, whatever procedure it stands in.
- `check` says why it stopped in its first line. `item open` ends with the file it saved.
- An option a command does not have stops it before anything is done. `watch add` takes one day: `--on 2027-01-18 --at 09:00`.
- `<command> --help` prints that command's own options.
- `init --claude-code` installs every hook, so a procedure comes up when its command runs. Before, that needed `--all`.
- `decide --supersedes` rewrites only the step that said the old rule, not another one that cites the same message.

Faster

- No command holds the records while it talks to a server. A shallow clone is never deepened.
- `reconcile` runs once at a time, stops after four minutes, and fetches by name only the branches it needs.

## 3.0.2 (2026-12-21)

- The board names finished work that has not landed from every lane, this lane first: returned, filed, ready, landing or
  waiting on a pull request, not parked, and unmoved for a day, including work whose holder has gone.

## 3.0.1 (2026-12-21)

- The repository no longer holds the 27 modules 3.0.0 replaced; the npm package never had them.

## 3.0.0 (2026-12-21)

- Smaller and simpler: 16 modules where there were 41, still with no dependencies. Mail, packets, returns, landing,
  budgets and deploy notes are built in; only the Claude Code hooks and the billing guard stay plug-ins.
- Recurring duties live in the records: `watch add <name> --at HH:MM --every 1d --do "<duty>"`. `watch <name>...` wakes
  an agent when its own duties fall due or its own branches and mail move, so no duty depends on one harness's scheduler.
- The owner's words are captured from any harness transcript, messages typed mid-turn included, read only from where
  the last read stopped, once each. A message holding a credential is never recorded.
- Each agent sees its own work first: `board --holder`, `watch list --lane`, with everyone else's in one line.
- A decision a procedure step already carries is archived as the step is written, and every write takes its time from
  the clock, never from a flag.
- Breaking: `plugins/mail.mjs`, `budgets.mjs`, `deploy-notes.mjs` and `packets.mjs` are gone (built in now). Return
  branches default to the `returns` prefix; set `returns.branchPrefix` in `records/config.json` to keep another.

## 2.7.0 (2026-12-19)

- `push` saves and shares the records in one step: renders the views, commits the records, HANDOFF.md and the views,
  then fetches, merges and pushes with retries, so agents stop hand-rolling the loop and two writing at once both land.
- `mail watch <name>` waits for new mail and exits printing it, so an agent runs it as a background task that wakes it:
  mail that asks wakes it at once, the rest after `--batch` seconds so it is read in one go, and it resumes where it stopped.
- Work items merge field by field. Two agents who update the same item minutes apart no longer leave conflict markers that
  stop every push: each header field keeps the side that changed it (the later `updated:` when both did), and the log keeps
  every line of both, in time order. `init` names the driver in .gitattributes and every session start configures it.
- burn flags a step that cites the person's words for a rule those words do not say. A cite holds only what the quoted
  words carry, so an agent can no longer put a rule in the person's mouth by citing a nearby message.
- before ranks the decisions whose title and topics match a draft above broad ones that only match on body words, so the
  specific rule a draft touches comes first.
- burn counts the project's fundamentals as ground beside the person's decisions, so a rule that follows from one stands.
- reconcile closes an item from a landed branch only when the branch's name stands as whole words in the item's id, and a
  branch that several done items name closes none of them.
- decide binds words to an open question only when they share three or more distinctive words with it, never words
  spoken before the question was asked, and `--question none` binds to no question.
- gaps reads commands run through xargs and output read through fold.
- A status's first word is its kind: an item whose status reads "parked: not now, ..." is parked, so it no longer shows
  as silent work on the board.
- burn counts a decision as carried by a procedure only when a step that cites its words also says it. A step citing
  the same words for another rule no longer marks it as repeated.

## 2.6.2 (2026-12-18)

- reconcile's `ignorePrefixes` now also covers branches an item names in its text, so a branch that only carries work
  out (a packet sent to another worker) never closes the item as landed.

## 2.6.1 (2026-12-18)

- The prompt hook records the person's words with the message they answered: the end of the last reply that finished a
  turn, as `context: answering: ...`. A bare "yes" read days later says what it said yes to.

## 2.6.0 (2026-12-18)

- now opens with the person's own typed words of the last 48 hours, verbatim and newest first, before anything the
  records say, so a session reads what the person asked before any decision, item or handoff built from it. Relays and
  attachments are left out, and a project leaves out its own noise with `wordsNoise` (a regular expression) in
  records/config.json.
- brief prints the person's own words on the task, newest first and verbatim, before the decisions and items that
  match it.
- item done and item decline copy the returns an item names into its closed row, and reconcile reads closed.tsv and
  landed.tsv, so closing an item no longer leaves its returns' ideas held by nobody.
- incoming: a dispositions row names its branch by its first column, so a branch without a slash can be recorded.
- reconcile: a return heading that names a backlog line by its id (`idea-850-gr-4`) is a verdict, not an ideas
  section.

## 2.5.1 (2026-12-18)

- Wording. Messages, warnings and docs say "the person" where they said "the owner", so the tool reads the same in any
  project. Test fixtures use neutral worker ids.

## 2.5.0 (2026-12-18)

- Parking a whole topic. `recollector park "<topic>" --match <regex> [--except <regex>] --words <cite>` keeps the work
  on record and out of the way: every live item whose title, tags or area match reads as parked, `today` and `now` show
  one PARKED line with a count per topic, `brief` warns before anyone starts parked work, and only the person's words
  unpark it (`recollector unpark <id> --words <cite>`). `recollector parked [<id>]` lists them. An item tagged keep, or
  a job, is never parked by a topic. Before this, parking worked one item at a time, so new work on a parked topic
  looked as urgent as everything else.
- Procedures have no total size any more. Each job has one procedure and each fits a page, so the old 60 KB and
  12-step budgets only pushed rules the person gave out of their procedure. RECORDS TOO BIG now counts live decisions
  alone, and says how many are carried whole by procedure steps: those burn first, their words stay in the steps.
- Two rules from the same message are two steps. `decide --into` rewrote a step that only shared the new rule's cite,
  so a second rule from one message replaced the first. A step is now rewritten only by the words or title a rule
  supersedes, by the same rule said again, or by a rule that carries all its words and newer ones.

## 2.4.1 (2026-12-17)

- Finished work closes itself. The saved reconcile run (the hooks start it every 15 minutes) closes an item the moment
  every branch it owns is on its home, with the landing commits as proof, so nothing finished waits to be assessed
  again. A branch is an item's own when its name (without prefix, date or `-return`) is in the item's id: an item that
  only mentions another piece's branch stays open with its holder. `item done` with a landing commit closes too.
  `reconcile` lists these under LANDED until the next saved run closes them. This replaces "landed, not done".
- `today` says whether work piles up: what was opened against what landed over a day and three days, and who holds the
  most active work. When more arrives than lands it reads **PILING UP** and says to tell the owner that turn and ask
  what to do.
- `procedures --lost` no longer counts words a live product rule holds (a decision with `--spec`): a product's rules live on
  its product page.

## 2.4.0 (2026-12-17)

The procedure is the key record. Each job has one, one page long, with one owner, found by the words only that job
uses. Every rule the owner gave for the job is a step of it, and a step the person's words back is never dropped.

- `decide "<rule>" --words <cites> --into <procedure>` writes the decision (the record of why) and puts the rule into
  the procedure as a step ending with its cites, with the cites added to `words:`. A rule said again rewrites its own
  step. `--into <procedure>:<step>` replaces that step, and the words it held move to the procedure's new `replaced:`
  line. A decision that supersedes one a step holds rewrites that step in place, so the old rule never stays beside the
  new one. A decision with no `--into` whose words name a procedure says which one to put it in. Before, `--into` was
  ignored and rules lived only in decisions, so a rule folded into another decision could vanish from every search.
- `today` lists **RULES LOST FROM PROCEDURES**: the person's words a procedure carried in git history and none carries
  now, unless `replaced:` names them. `procedures --lost` prints them all with their quotes, newest first. Product pages
  are left out, since their rules are the decisions and words that name the product.
- A procedure is one page: `today` and `check` name any over 40 lines or 4,000 characters. This replaces the 12-step limit.
- The hooks remind, never paste. When a message, a job handed out or a command names a procedure (one of its `when:`
  words, or the tool it owns) or a product, the hook prints one line naming it and where to read it, so whoever does
  the work knows it exists and reads it first if they have not. A procedure whose file was opened, or a subject `brief`,
  `history` or `spec` ran on, is not named again for two hours, and a new session or a compaction forgets those reads.
  The pre-tool hook now sees file reads (`Read` joins its matcher) for this. Before, a whole procedure or a product's
  history was pasted into the context, often for work already read. Keep `when:` to the words only that job uses.
- A message that carries an upload (a worker's report) prints no SAID BEFORE, no procedure and no product.
- `procedure update <id> --replaced <cites>` records the words a newer rule replaced.
- The agent guide and the integrator's brief say the same: rules are steps of their procedure, and a fold keeps every one.

## 2.3.0 (2026-12-17)

- The hooks put the right procedure in front of the work, found one way (`procedureMatches` in the new
  `procedures.mjs`). Before a command, the procedure that owns the tool it runs (`on:`) prints in full, once an hour.
  Before a message or job handed to a helper, and on the owner's message, the procedure whose `when:` terms the words
  say prints in full, once in ten minutes, with the others named. Before, only product and platform names reached the
  hook, so a message about "test lanes" and "model quota" never showed the procedure whose step said "no reserve".
- `when:` terms match their plurals and a hyphen for a space ("test lanes" says "lane", "anti-gravity" says
  "anti gravity"), and never inside another word.
- A command's here-document text is not matched: it is a file's content, not a tool being run.
- Procedures carry one `owner:` (`procedure --owner WHO`), printed with the procedure. `today` lists **PROCEDURES WRITTEN
  TWICE** (pairs owning one tool or sharing most of their terms: merge each pair) and **PROCEDURES WITH NO OWNER**.
  It refuses nothing.
- **SAID BEFORE**: when the owner's message repeats a live decision recorded on an earlier day, the prompt
  hook names it with the days the owner said it. The record held it, so the lead fixes the path that should have shown it.
- The integrator's brief: folding one decision into another keeps every rule it held in the kept decision's title.


- The package now ships `record-health.mjs`, `jobs-view.mjs` and `before-eval.mjs`. `today`, `jobs` and `core` import them, so a
  package without them could not start.
- `burn` no longer offers a ready-made archive command. A decision with no cite of the owner's found reads "find the person's words for it
  and add the cite; it stands unless newer words or the live product contradict it". `burn --archive` takes one decision
  and `--because "<the contradiction>"`, and writes `archived` and `archived_because` into the archived file; without a
  reason it archives nothing. On 16 Dec 21 decisions were archived in one commit on the old "none of the person's words" line, and
  7 of them were the owner's.
- `today` lists **WORK THAT VANISHED**: work item files deleted in the last two days that no landing, fate line,
  disposition or live item names, with the commit to restore each from. `item done` and `item decline` always leave a
  line, so only a hand deletion shows here.
- The integrator's brief says: not finding the person's words is never a reason to archive, close or rewrite; never delete a record
  file by hand.

- `today` opens with the record's health. Past a limit it reads **RECORD OUT OF HAND** with the counts (open with no
  holder, branches no record holds, backlog, past due) and the fix: send an integrator
  with the brief from `recollector integrator`. Under the limits it reads **RECORD HEALTHY** in one
  line. Limits live in `records/config.json` under `health`. It refuses nothing.
- `today` lists the person's words older than 7 days: open items whose newest cited word from the owner is over a week old, the
  ones that wait on the owner first. Newer words or the live product may have overtaken them; the newer one wins, and the
  reader rewrites or closes the record on the spot instead of putting it to the owner.
- `recollector integrator` prints a ready brief for the integrator: the counts, its work in order, and the overtaken
  records to check.
- `history` prints a procedure in full under its own topic even when another topic named it under "Also for". Work on
  "Paint for iOS" named the Apple procedure under Paint, so the iOS apps' topic printed another procedure and
  its Firebase device step never came up.
- Landed is not done. `item done` on a landing alone (an outcome that starts `Landed on`, or proof that is only
  `commit:` lines) keeps the item open as `landed, not done` and prints its next. It closes with
  `--seen "<where a person sees it in the app>"`, which goes into the outcome. `item decline` still ends work by name.
  `board sync --apply` goes through the same check.
- `reconcile` prints **LANDED, NOT DONE** with each item's next in place of DONE BUT OPEN and its ready-made close
  commands. On 15 Dec 18:14Z those commands closed 26 unfinished items in one commit.
- Work lives under jobs, and the board shows it that way:
  - Once a project has a job, `item open` and `item idea` open new work under one: `--job <job-id>` names an open job, or
    `--tags job` makes the new item a job itself. Anything else is refused with the list of open jobs. A project with no
    job opens work as before until its first.
  - `job open <title> --holder <who>` opens a job. `jobs <job-id>` prints one job whole: every piece, its state, owner and
    next step, ideas and parked included.
  - The board prints **JOBS**, each job with its open pieces under it (in flight, waiting, then next), whatever lane a
    piece sits in, in place of IN FLIGHT, WAITING and NEXT. Work under no job is listed first as **NOT UNDER A JOB**.
    The rendering is `jobs-view.mjs`, a core module.
  - An ask by team mail opens as a job of its own, held by the receiver.
  - `incoming --sort` names, in `handover/dispositions.tsv`, each started branch whose content a home already holds
    (merging it there changes nothing: a copy, squash or patch landed it under other commits), so only work no home has
    stays in front of the lead.
- A job and every piece started under it stay open together, each with an owner, until each piece has landed or been
  dropped by name:
  - A piece is a work item tagged `job:<job-id>` (`item open|update ... --job <job-id>`). A job is an item with pieces
    under it, or tagged `job`. `recollector jobs` lists each job with its open pieces, then the items under no job.
    `today` prints **JOBS** and **NOT UNDER A JOB**.
  - `item done` and `item close` (and `board sync --apply`) on an item that still has an open piece, or a branch no home
    holds and no `handover/dispositions.tsv` line names, keep it open with status `closing` and print what it waits on.
    `item decline <id> --note "<why>"` drops a piece by name, and a dispositions line drops a branch by name.
  - `tidy` removes closed items only. Nothing unfinished, ideas and parked items included, goes to `records/backlog.md`
    any more. On 1 Dec it had moved a small job there after 3 idle days, and nothing read it again.
  - `health` counts open items with no owner in place of idea items among the work.
  - `today` (and so the prompt hook) prints **STARTED WORK NO RECORD HOLDS**: every branch with a commit in
    `incoming.branchDays` (30) days, any prefix, mailed or not, that no home holds (merged, or its tip's subject or its
    name in a home's log) and no work item, landing, shipped row or `handover/dispositions.tsv` line names. Evidence and
    receipts branches (`incoming.notWorkPrefixes`, default `ci/ build/ deploy/ briefs/ evidence/ proof/ claims/ job/
    team/`, names or tips that say receipts, and merge tips) are left out. The backlog does not count as a fate. It prints
    the count by prefix, the 3 newest and the 2 longest waiting, and `recollector incoming` lists them all.
  - `today` prints **OFF THE BOARD** with the backlog's item count until each line is back on the board or closed.
  - The mail check and the branch check share one merge walk and one log read (about 1.5 s on 7,600 refs).
- Unmoved work sits where it cannot be skipped, in concrete named lines instead of counts or dumps:
  - `today` prints a 5-line **UNMOVED** block right under the owner's questions across every lane and unlaned: the 2 newest
    finished-but-unlanded branches (from `reconcile`'s cache, newest finished first) and the 3 oldest untouched active
    items (excluding `parked`, `idea`, and `queued`), each with id, age, holder, and next step. `hook prompt` prints
    this block in place of the `BOARD` and `RECONCILE` count lines, and `now` prints it at the top.
  - `board` (`laneBoard`) sorts **IN FLIGHT** and **WAITING** oldest-untouched first and includes unlaned items so
    stalled work rises to the top. `item update` refuses any `--status` starting with `done` (use `item done --outcome`).
  - `history` matches open work by stems across all live items (`known.mjs`) using each item's title, tags, and `where`,
    oldest first, working even for topics with no `spec:` procedure. Hooks cap open work at 5 lines plus
    `+ N more: recollector history <topic>` (and bound generated spec previews) to stay under `HOOK_BUDGET`.
  - `reconcile` drops `STUCK` and its count (`today` and `board` own staleness), keeps the `(unmoved a day or more)`
    flag on branches held only by unmoved items, sorts **UNFOLDED** unheld-or-unmoved first then newest finished, and
    keeps **DONE BUT OPEN**'s "read each landing commit" wording. `now` shows each `reconcile` section whole instead of
    slicing at 16 lines.
- SAME FAILURE no longer fires on text that only quotes a failure. stderr counts in full. Of stdout, only short
  lines that are not a list, quote, heading or table line count, and a command that reads the records counts by its
  stderr alone. On 11 Dec two of its three out-of-memory lines came from a burn printing last night's records.
- A message another session sent (Claude Code hands it over as a prompt in `<cross-session-message>`) is a relay, as the
  lead's `@"..."` is: it is kept as a relay, never as the person's words, and the prompt hook prints no KNOWN ON THIS for
  it. The KNOWN test reads its fixture at a fixed time, so it holds whatever the clock and the records say.

## 2.2.0 (2026-12-11): small records

- INCOMING WORK NOT ON THE BOARD (`incoming.mjs`, printed by `today` with every message of the owner's): any branch named in mail
  to the lead's inbox (or a lane's) in the last `reconcile.days`, whoever sent it, that exists on the remote, that no home
  branch holds (merged, or the same tip subject), and that no work item, landed or shipped row, or dispositions line
  names. It shows the turn it arrives and stays until one of those holds. `recollector incoming` lists them all. On
  13 Dec a branch to land reached the lead by mail, the mail watcher marked it read, the board counted no mail, and from
  that evening the per-message hook printed no open work, so it was lost. On 14 Dec it found 48 such branches. It refuses
  nothing.
- HOW THIS WORK IS DONE, THEN ITS HISTORY (`history.mjs`): when the owner's message or a job the lead hands out (send_message,
  create_session, a brief or packet file, or mail to a job) names a product or a platform (iOS, Android, Windows), the
  records hook first prints the procedure whose `when:` matches it, in full, and names the others that apply. Then it
  prints the history as facts: the owner's newest words on it, the last landed and shipped rows, and the open items closest to
  the work, each with the newest problem in its log. Once in ten minutes a topic. `recollector history <text>` prints
  the same. The lead's records hook now runs it on the owner's messages and on Bash, Write, Edit and tool calls. On 12 Dec the
  lead restarted finished converter work. On 14 Dec iOS work went on for days without the Firebase device runs the
  team had already done, because no hook ever put the Apple procedure in front of the owner. It refuses nothing.
  handover/tools/records-hook.sh runs it on `pre` and `prompt` (`recollector hook history`), and the pre matcher adds
  Write, Edit and MultiEdit, only for this.
- RECORDS TOO BIG (`size.mjs`): `now`, the start hook and the prompt hook print one line when the live decisions or the
  procedures are over their size (150 live decisions, 60 KB of procedures, 12 steps a procedure, set by `size` in
  records/config.json). Burn before you add. It refuses nothing.
- The burner lists every live lead's call with none of the person's words, not only the ones that restrict, and any
  decision of theirs about a moment that has passed ("tonight", "today"). `recollector burn --archive <id>,<id>` moves
  the ones that no longer serve them to records/archive/decisions, where their words stay cited.
- SAME FAILURE TWICE (`failures.mjs`): the tool hook notes each command whose output shows the machine out of disk or
  memory. When it happens twice in three hours, `now`, the start, prompt and pre hooks print one line: fix the cause
  first (measure, free the room, run it alone), because retrying as it is fails again. It refuses nothing.

## burn (9 Dec)

- `recollector burn` lists the rules nothing of the person's stands behind: a never, always, must or do not that no decision with their words covers, a procedure step that tells a story, and a lead's call that restricts. The board prints its count each turn. It reports and never edits.

## Unreleased

- `reconcile` prints, under each DONE BUT OPEN item, the one command that closes it:
  `recollector item done <id> --outcome '<Landed on home: subject>' --proof commit:<sha>@<home>`, its proof the commit
  that put the work in a home (the branch tip, or the home commit that names the branch, carries its subject or copied
  its files in). Run as printed, it passes `item done`'s proof check.
- KNOWN ON THIS (`core.mjs knownItemLines`): on each message from the person, the prompt hook prints, above the board, the
  items the message is about (live, or done in the last three days, matched on their title and log as decisions are),
  each with its title, status and its last six log lines written before the message (bookkeeping lines left out), so
  the lead reads what the records already hold before answering. It refuses nothing. `RECOLLECTOR_NOW` replays a past
  message against today's records.
- Idle workers (`workers.mjs`): `records/workers.json` lists every worker the lead runs (session id, mail id, job slots).
  The last job given (a `send_message` to its session, logged by the pre hook, a mail to its inbox, or
  `recollector worker <id> job`) and the last word from it (its mail, a relayed cross-session message, or
  `recollector worker <id> word`) are read from the hooks and the mail branch. A worker with no job from the lead for two
  hours is idle (a word is not a job), and each of a worker's job slots counts apart, by its own last mail either way.
  Idle workers are the first lines of the board, above its BOARD line, with how long, and on the lane that runs the
  roster the first lines of the start and prompt hooks every time and of the pre hook at most every half hour, until
  `recollector worker <id> job` records one, and the first lines of `before`'s output. Nothing refuses (no automatic
  blockers): `before` no longer refuses a message to the person while a worker is idle.
  `recollector now`'s TEAM line reads the same roster when `mail.team` is not set, so there is one list of workers.
- Procedure gaps (`gaps.mjs`): when a shell command runs a job (build, sign, package, deploy, walk, release, apk, bundle,
  msix, beta, upload) and no procedure's `on:` or `tool:` covers it, the tool hook prints NO PROCEDURE and logs it
  in `records/lanes/gaps.tsv`. The board shows JOBS WITHOUT A PROCEDURE until a procedure covers each one.
- A correction from the person opens a rewrite of the procedures it touches (`records/lanes/rewrites.tsv`). The board
  shows PROCEDURE REWRITES OWED until a commit to `records/procedures` lands after it.
- `before` refuses a message to the person that delivers an APK, bundle, zip, package, deploy or upload built by a job
  no procedure covers. `--ok` does not clear it: writing the procedure does.
- `before` stops a draft for the person that names an idea as not built or worth doing until each one is built or held as
  an item (`unbuilt-ideas`). Hold them with `item open` (or `item idea` for what needs their yes), then pass `--ok "held: <ids>"`.
- `before` stops a draft that breaks one of the project's standing refusals, listed in `records/config.json` as
  `before.never: [{id, match, line, except}]`. A sentence matching `match` and not `except` prints that `line`.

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
- The person's words go to the lane of the lead they were sent to, and a board lists only its own lane's words.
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
