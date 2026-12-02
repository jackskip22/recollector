# Neon lane: recollector-core (keep a team on track)

You work in this folder, a worktree of the public Recollector repository (MIT), on branch neon/core-on-track-20261202. Commits are authored `rapier.website <noreply@rapier.website>`, no co-author line. Never print keys, never use `git stash`, `pkill -f` or `pgrep -f`. Push only `git push -q origin <sha>:refs/heads/neon/core-on-track-20261202` and check the tip with git ls-remote. Never push main.

Recollector is a universal tool: nothing specific to one project or lab goes in. Its rule: it adds only what a capable model would not do on its own and what cost a team to learn; it shows goals and why, never constraints on how an agent works; a hook never makes the agent answer it.

carbon/FABLE-ANSWER.md is an advisor's answer on why a team with the right decision recorded still breaks it. Implement its "Core change" items and its six "Core acceptance tests" in recollector.mjs and recollector.test.mjs here, keeping the tool small:
1. `decide` names a live decision on the same topics (id and date). Without --supersedes or --beside, the pair shows under LOOSE ENDS in `now` until settled. A decision with no cite of the person never outranks one with a cite; `brief` marks it "lead's call".
2. Exactly one pinned MISSION prints in `now` and ORDER, the newest, with the time of its cited words.
3. `now` prints the mission, WAITS from parked items, decisions made or retired since the caller's last `now`, and decisions sharing a tag with items the caller holds; everything else is a count reached by `brief`. Newest first, dated.
4. `item update` that parks, declines or untags an item tagged with a release prints the release's scope decision and the cited words, or "no words cited".
5. `hook prompt` stores a prompt that starts with an uploaded file reference (`@"...`) as `source: relay`, never quoted as the person's words.
Write each acceptance test first, see it fail, then pass. Run the whole suite (`node --test`). Write carbon/REPORT.md listing each change, its test and the suite count, commit and push.
