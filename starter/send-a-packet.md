---
id: send-a-packet
title: Send a packet
when: send a packet, delegate, worker packet, offline sandbox, advisor
tags: starter
---

A worker cannot recover a missing decision, input or acceptance check from the lead's memory.

1. Make the packet self-contained: the person's goal and reasons, relevant settled decisions, work to do, acceptance checks and expected return. A worker should understand the assignment without the lead's memory.
2. Use `recollector about <the work>` and `recollector about --settled` to recover the agreed scope. Include the person's recorded words so a worker's uncertainty cannot replace their decision.
3. Select the starting branch and copy its full commit hash from `git rev-parse HEAD`. Name the relevant files, so the worker and reviewer can identify the same source.
4. Provide the inputs the worker needs. An offline package includes the source, tools and data needed to complete the task, because the worker cannot fetch a missing dependency.
5. Specify how to return the changes, report and evidence, and where they will be received. Save a fresh return after finished parts because a session can end before the whole assignment does.
6. Have each report name the exact tip and distinguish what passed, failed or was not run. Evidence is useful only when another agent can tell what it proves.
7. Check the packet with `recollector check <packet>` and send the checked text. Record the holder, branch and next action so the assignment remains visible after a reset.
