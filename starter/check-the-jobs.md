---
id: check-the-jobs
title: Check the jobs
when: check the jobs, job check, worker status, silent worker, stopped worker
tags: starter
---

A silent worker or expired runner can leave apparently staffed work making no progress.

1. Read `recollector now`, `recollector who`, the newest reports and live job status. Work can appear staffed even after its worker has stopped.
2. Resolve the concrete questions in new reports and confirm workers have the current shared tip. Missing context can leave a capable worker waiting or solving the wrong problem.
3. Compare each worker's progress with the goal and next deliverable. Give available workers the most valuable unfinished work they can advance, so attention follows the person's goal.
4. Move a silent or stopped worker's unfinished work to one that runs, carrying its exact tip and latest return. Use `recollector move <from> <to>` where appropriate, so progress survives a session ending without asking the person to resume, relaunch or restart agents.
5. Check the tools and runners needed by active work. Restore what is missing, so apparently running work has the resources to continue.
6. Update affected work items with their holder and next action. Keep promises open until the person receives the checked result, so ownership and delivery remain clear.
7. Check the update with `recollector before <update>` and send the checked text. If a check fires on text that already passed, repair the check so the person does not receive the agent's conversation with its own tooling.
