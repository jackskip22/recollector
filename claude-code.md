# Recollector in Claude Code (optional add-on)

Recollector works in any agent from `AGENTS.md` alone: `board` at every start, `about` before a task, `check` on anything
that leaves you. Claude Code can run those for you at the moments an agent forgets, with hooks. Nothing here is needed, and
nothing here changes what the records say: the hooks only call the same commands.

```sh
npx recollector init --claude-code
```

adds seven command hooks to the project's `.claude/settings.json`, preserving existing settings. When the records live in a
different checkout from the session's project folder, put the same hooks in `~/.claude/settings.json` instead. Select that
checkout in every command, quoting a path with spaces, for example `npx recollector --root "/path/to/records" hook start`.

| Hook | Command | What it does |
| --- | --- | --- |
| SessionStart | `recollector hook start` | prints `board`, which opens with what they asked for and nobody finished, and any procedure whose `when` contains `session start` |
| SessionStart | `recollector hook hello` | shows the person one line: that their messages are being saved |
| UserPromptSubmit | `recollector hook prompt` | prints the items it is about with their last log lines (KNOWN ON THIS, above the board), matching decisions and promised work, and suggests `decide` or `save --note` |
| PreToolUse, on the tools that send | `recollector hook send` | lets stamped text through and runs the same report as `check` on unchecked file, message and prompt text. A file that goes to the person is written down as handed over, so nobody asks whether they got it |
| PreToolUse, on Bash and MCP tools | `recollector hook pre` | before a command, names the procedure whose `on:` it runs, once a session. Before a message, names a decision it is plainly about (five of the six rarest words of the title together), once a session, in one line. A step that names the script about to run comes up with it, whatever procedure it stands in. Once in three hours it says the first order nobody finished. It never refuses |
| PostToolUse, on Bash (async) | `recollector hook tool` | logs a lane's events (pushes, banks, mail, packet builds) to its board's ACTIVITY |
| PostToolUseFailure, on Bash | `recollector hook tool` | the same for a command that ended in an error: names a flaky test and who has it, remembers a site that refused |
| Stop | `recollector hook stop` | saves the words left in the transcript and says if any typed message is missing. It stays silent after `check` in the current turn or for a stamped reply. Otherwise it flags an unchecked reply only when it breaks a rule |

The send hook's matcher names Claude Code's sending tools (`SendUserFile`, a remote session's `send_message` and
`create_session`). Add any other tool your harness uses to send something out.

The prompt, send, and stop commands read the harness event as JSON from stdin.

Every message a person typed is saved, in every session whatever it is called. The transcript says who typed it: `origin.kind` is `human` (the apps), `promptSource` is `typed` (the terminal), or the same on a message sent mid-turn. An agent's brief, a scheduled prompt, a task notification, another session's message and a tool result carry no such mark and are never saved as the person's. A message with a sign-in code, a key or a token is refused whole.

Each hook (`pre`, `tool`, `send`, `stop`, `about`, and `start`) saves what is new in `transcript_path`, by appending to the day's file under a lock of its own, so no other command delays it. `start` (also after a compaction) and `stop` then compare the whole transcript with the records and, if any typed message is missing, say how many and give the command that puts them back (`save --from`). `hook save` does only that, for a harness that wants a stop hook which never blocks. The prompt hook runs before the transcript holds the message, so it records from the event only when the harness passes no transcript. Commit and push are yours to run: a failure there never loses the words. `node replay-words.mjs <transcript.jsonl> <records/words>` counts typed, saved and missing. `RECOLLECTOR_NO_CAPTURE=1` turns saving off.

A send that breaks a rule returns a JSON denial. Fix the draft, or run `check <file> --ok "<why it obeys>"` for a real exception to stamp a compliant draft. A send that breaks no rule goes through at once, silently: the hook never stops an obeying send to show reminders or procedure lines. The hook communicates a denial in JSON while exiting 0.

The stop hook reads `transcript_path` from the event. A `check` tool call counts only after the latest user message, while
tool results keep the current turn open. A reply that breaks no rule is silent. It also stays silent
when `stop_hook_active` is set or no transcript is available. When it does flag a reply, it records that it has shown the
warning so it does not repeat it for the same text. It does not verify whether a recorded `check` call succeeded.

## Working as a lead

- Write each reply, mail and packet as a file, run `recollector check <file>`, and send exactly what passed. The send hook
  lets current stamps through in the same records checkout. Stamps last 24 hours and normalize whitespace. Changed
  wording needs another check.
- If a checked draft is stopped, check the records checkout, changed wording and stamp age with
  `recollector check --stamped <file>`. Fix a hook that still rejects current stamped text. Never answer the hook with
  another message.
- Sessions you start and the messages you send them go through the send hook like files.
