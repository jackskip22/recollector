# Core-on-track report

Branch: `neon/core-on-track-20261202`
Suite: `node --test` — **71 tests, 71 passed, 0 failed** (65 existing + 6 new core acceptance tests).

## Changes and acceptance tests

1. **Same-topic decision detection, `--beside`, LOOSE ENDS conflict pairs, and cite ranking (`recollector.mjs`)**
   - `decide` names any other live decision sharing a topic (with id and date) and supports `--beside [ID]` alongside `--supersedes ID`.
   - Unsettled pairs of live decisions sharing a topic appear under `LOOSE ENDS` in `now` with a clearing command until settled with `--supersedes` or `--beside`.
   - `findDecisions` ranks decisions citing the person's words ahead of uncited decisions (and breaks ties newest first by `updated`, cited word time, and file mtime). `brief` (and `before`/`ask`) marks uncited decisions `"lead's call"` and prints dates.
   - Dotted version tokens (such as `8.6.0`) are indexed by `topicTokens` so `brief <version>` matches release decisions.
   - **Tests:**
     - `recollector.test.mjs`: `1. flags two live decisions on the same topic in decide and now LOOSE ENDS until settled with --supersedes or --beside` (written first, failed before implementation, passes after).
     - `recollector.test.mjs`: `3. ranks a cited decision above an uncited one and marks the uncited one lead's call in brief` (written first, failed before implementation, passes after).

2. **Single newest pinned `MISSION` in `now` and `ORDER` (`recollector.mjs`)**
   - `activeMission` picks at most one live pinned mission decision (`mission`/`goal` topic or `MISSION`/`GOAL` title), cited ahead of uncited, newest first.
   - Both `now` and `hook prompt` (`ORDER`) print exactly one `MISSION` with the timestamp of its cited words; stale older pinned missions do not print under `MISSION`, `STANDING`, `DECIDED`, or `ORDER`.
   - **Test:**
     - `recollector.test.mjs`: `2. prints exactly one pinned MISSION in now and ORDER, the newest, with the time of its cited words` (written first, failed before implementation, passes after).

3. **Focused `now`: `WAITS`, decisions changed/retired since last `now`, held-tag decisions, and count (`recollector.mjs`)**
   - `now` prints `MISSION`, `WAITS` from parked items (newest first, dated), release scope counts (`<release>: N in scope, M not done` when release-tagged items exist), and under `DECIDED`: decisions made or retired since the caller's last `now` (defaulting to the last 24 hours on first run, tracked per checkout and `--holder` / `RECOLLECTOR_HOLDER` in the git dir state file `recollector-now.json`) plus live decisions sharing a tag with items the caller holds, newest first and dated.
   - Remaining live decisions print as a count (`+ N more: recollector brief <topic>`).
   - **Test:**
     - `recollector.test.mjs`: `4. prints WAITS, changed/retired decisions since last now, held-tag decisions, and a count of the rest` (written first, failed before implementation, passes after).

4. **Release scope check on `item update` / `item decline` and `now` (`recollector.mjs`)**
   - Added `--untag` (and `-tag` / clear support in `--tags`) to `item update`.
   - Parking, declining (`item update --status declined` or `item decline`), or untagging an item with a release tag prints `RELEASE SCOPE` with the release's scope decision title, its cited words verbatim, and either the update's cited words verbatim or `"no words cited"`.
   - `now` prints `<release>: N in scope, M not done` for any release tag present on non-declined work items.
   - **Test:**
     - `recollector.test.mjs`: `5. prints the release scope decision and cited words or "no words cited" when parking, declining, or untagging a release item` (written first, failed before implementation, passes after).

5. **Relayed upload prompts stored as `source: relay` and never quoted as the person's words (`recollector.mjs`)**
   - `hook prompt` marks prompts starting with `@"` (or `@“`) as `source: relay` instead of `source: prompt`.
   - Entries with `source: relay` are excluded from `ask`, `now` / `now --full`, `brief` `[WORDS]`, `saidAbout` (`SAID`), `standingWords`, `looseEnds`, release scope word quotes, and `decide` quoting/citation (with a warning if cited in `decide`).
   - **Test:**
     - `recollector.test.mjs`: `6. stores prompts starting with @"..." as source: relay and never quotes them as the person's words` (written first, failed before implementation, passes after).
