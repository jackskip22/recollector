# Delegating work

These handoffs preserve the person's intent and usable work when sessions end.

For an agent that reaches the repository, `recollector job start "<what>" --to <who>` does most of this: the brief stands on the job's page
with the person's words and the exact start, every report carries its commit, and `recollector jobs` names what nobody took, what was
finished and is on no branch that goes out, and what waits for you. What follows is what makes a good brief, and how to work with one that
cannot reach the repository: write its page for it, with `job take <job>` and `job say "<line>" --job <job> --as <who>`.

1. Send a self-contained packet: the person's settled decisions, why in their words, the exact starting revision,
   what proves the work done, and what to return and where. Select the starting branch and copy its full hash from
   `git rev-parse HEAD`. The worker should not have to reconstruct the intent or guess which code was meant.
2. Every report names its exact tip and the checks actually run, with **not run** for anything untested. That makes
   the evidence usable when the code changes or another agent takes over.
3. Give an offline worker every input the task needs, including sources, tools and data. Missing inputs cannot be
   recovered from the lead's memory or a repository the worker cannot reach.
4. Save a fresh return after each finished part, because a session can end before the whole task does. Keep the
   completed work available to the agent that will continue or integrate it.
5. Record what happened to every return: integrated with its commit, declined with a reason, or still open with a
   holder and next action. Give its findings and ideas an outcome so filing a report does not bury unfinished work.
6. A worker's advice to defer agreed scope does not change the person's decision. Check the recorded decision before
   acting on that advice, so the person does not have to settle the same question again.
7. Announce each new shared tip with what changed, so workers know which work and evidence still apply.
8. Land work through one queue, first in, first out. A new batch builds on the newest batch in flight, so it lands as a
   fast-forward the moment the one ahead lands, with no merge and no second check. A batch someone has built on is never
   rebuilt: what changes goes in the next one.
