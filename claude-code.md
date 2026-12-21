# Recollector in Claude Code (optional add-on)

Recollector works in any agent from `AGENTS.md` alone: `now` at every start, `brief` before a task, `before` on anything
that leaves you. Claude Code can run those for you at the moments an agent forgets, with hooks. Nothing here is needed, and
nothing here changes what the records say: the hooks only call the same commands.

```sh
npx recollector init --claude-code
```

adds four command hooks to the project's `.claude/settings.json`, preserving existing settings. When the records live in a
different checkout from the session's project folder, put the same hooks in `~/.claude/settings.json` instead. Select that
checkout in every command, quoting a path with spaces, for example `npx recollector --root "/path/to/records" hook start`.

| Hook | Command | What it does |
| --- | --- | --- |
| SessionStart | `recollector hook start` | prints `now` and any procedure whose `when` contains `session start` |
| UserPromptSubmit | `recollector hook prompt` | records the person's prompt, prints the items it is about with their last log lines (KNOWN ON THIS, above the board), matching decisions and promised work, and suggests `decide` or `note` |
| PreToolUse, on the tools that send | `recollector hook send` | lets stamped text through and runs the same report as `before` on unchecked file, message and prompt text |
| PreToolUse, on Bash and MCP tools | `recollector hook pre` | prints the steps of each procedure whose `on:` names the command, just before it runs, once in 10 minutes per procedure. It never refuses |
| PostToolUse, on Bash (async) | `recollector hook tool` | logs a lane's events (pushes, banks, mail, packet builds) to its board's ACTIVITY |
| Stop | `recollector hook stop` | stays silent after `before` in the current turn or for a stamped reply. Otherwise it flags an unchecked reply only when it breaks a rule |

The send hook's matcher names Claude Code's sending tools (`SendUserFile`, a remote session's `send_message` and
`create_session`). Add any other tool your harness uses to send something out.

The prompt, send, and stop commands read the harness event as JSON from stdin. Empty prompts, slash commands, harness notices, compaction summaries, tool results, and messages containing credentials are skipped whole. Every hook event (`prompt`, `pre`, `tool`, `send`, `stop`, and `history`) also syncs newly appended user messages and mid-turn queued messages from `transcript_path` silently and idempotently, tracking the byte offset in a temp-dir cursor file outside the records and starting over if the file shrinks. When lanes in `records/config.json` pin `session_*` holders, only a lane-holding session captures words. Set `RECOLLECTOR_NO_CAPTURE=1` in any worker or subagent session to disable capture explicitly.

A send that breaks a rule returns a JSON denial. Fix the draft, or run `before <file> --ok "<why it obeys>"` for a real exception to stamp a compliant draft. A send that breaks no rule goes through at once, silently: the hook never stops an obeying send to show reminders or procedure lines. The hook communicates a denial in JSON while exiting 0.

The stop hook reads `transcript_path` from the event. A `before` tool call counts only after the latest user message, while
tool results keep the current turn open. A reply that breaks no rule is silent. It also stays silent
when `stop_hook_active` is set or no transcript is available. When it does flag a reply, it records that it has shown the
warning so it does not repeat it for the same text. It does not verify whether a recorded `before` call succeeded.

## Working as a lead

- Write each reply, mail and packet as a file, run `recollector before <file>`, and send exactly what passed. The send hook
  lets current stamps through in the same records checkout. Stamps last 24 hours and normalize whitespace. Changed
  wording needs another check.
- If a checked draft is stopped, check the records checkout, changed wording and stamp age with
  `recollector before --stamped <file>`. Fix a hook that still rejects current stamped text. Never answer the hook with
  another message.
- Sessions you start and the messages you send them go through the send hook like files.

On the lane that runs `records/workers.json`, the start and prompt hooks print IDLE first, every time, and the pre hook
prints it first at most every half hour: each worker or slot with no job from the lead for two hours, with how long,
until `recollector worker <id> job` records one. Nothing refuses.
