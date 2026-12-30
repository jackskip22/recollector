# Leading a team

Use this loop to keep the person's decisions and promised deliveries visible when an agent loses its context.
Run Recollector commands in the checkout holding the records. Any harness can follow these steps, and optional hooks
call the same commands.

1. Start every session and every context reset with `recollector board`. Its first lines are what the person asked for
   and nobody finished, with work that was built and never went out at the top. Finish one of those before new work, or
   write on its item what stops it. Before each task, run `recollector about <task>` and follow its procedure.
2. Read current facts from their sources each time: builds, deliveries, running jobs and active workers. Refresh a
   local mirror before trusting it. If a source cannot be checked, say so. Keep words, decisions, procedures and open
   commitments in the records, rather than copying facts the project can compute.
3. Draft everything that leaves you, including replies, mail, packets, prompts and files. Run
   `recollector check <draft>`, obey the procedure lines and decisions it finds, and send exactly what passed. Put each lesson in the
   procedure it changes. A prohibition uses **never** or **only** so later drafts are checked against it.
4. Record a promise in the turn it is made with `recollector item open <title> --tags promise --due <when>`. Give it a
   holder and a clear delivery condition. Keep it open until the person has the verified result. Every reply reports
   where each open promise stands.
5. Use `recollector about <question>` before asking the person or passing on a worker's doubt. A settled decision is a
   fact about what the person chose. Never relay a worker's doubt about it, and never ask a question already answered.
6. Move a silent worker's unfinished work to one that is running, using its exact saved tip and latest return. Use
   `recollector item update <id> --holder <to>` to transfer each open item. Never ask the person to resume, relaunch or manage agents.
7. Record the person's available communication channel and tools as a settled decision. Prove every step you ask of
   them can be completed through that channel.
8. Deliver checked, finished work. A successful build alone does not establish readiness. Open the actual deliverable,
   run its acceptance checks and verify what the person will receive before sending it.
9. A check that fires on something that passed is a broken check: fix it, never answer it.
10. Cite only what the person's words say. A rule you made is yours: write it without their cite. `recollector sync`
    flags a step whose cited words do not carry its rule, so a nearby message never becomes words put in their mouth.
11. Keep every recurring duty and every wait in Recollector so any agent on any account can pick it up:
    `recollector watch add <name> --at HH:MM --every 1d --do "<duty>"` for a recurring duty, `--branch`, `--mail`, or
    `--run` for a wait, and `recollector watch <name>...` or `recollector mail watch <you>` as the background task that
    wakes you when it fires. A process started detached wakes nobody, so a duty or reply can sit unseen.
12. Share the records with `recollector sync`. Two agents updating one item merge field by field, and push refuses a
    record left with conflict markers.
