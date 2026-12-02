# Fable: team-on-track-20261202

Packet `handover/packets/fable/team-on-track-20261202.md`, code at `1f2f2701177ddb159fd58e95b19457a437772275`, served by `claude-fable-5-2`, stop `end_turn`, 1 turn(s), 7 min, $1.36.

**Outcome.** The right decision loses because the records keep the old one live beside it, and the one text ranked above everything (the pinned GOAL) is the stalest in the system. Retire the contradicted decisions today, make replacing the default, and check his assets by hash rather than by rule.

**One gap first.** `recollector.mjs.txt` is the Rapier wrapper. `now`, `brief`, `before` and `hook` live in `tool/recollector.mjs`, which it imports and the packet does not carry. So how `before` matches is taken from MISSES.md, unverified. The diffs below cover the wrapper, the hook script and AGENTS.md. Core changes are given as behavior plus test. Send `tool/recollector.mjs`, `records/config.json` and one real `now` printout to get those as diffs.

## 1. Root cause

- **Nothing replaces anything.** `decide` takes `--supersedes` only as an option (records.md step 3), and `titles.txt` shows it goes unused. Eleven subjects hold two to six titles each, including both sides of misses 2, 3 and 4. A lookup that returns both sides returns permission. (This assumes `titles.txt` lists live decisions, which its size beside MISSES.md's "240+" suggests.)
- **The stale GOAL is obeyed by rule.** AGENTS.md says "Only work that serves the pinned GOAL starts" and "Never end a turn idle". The pin still read "Android and iOS finished too", so the Play lane was the system working as written.
- **The misses were acts, and `before` reads prose.** They were an asset edit and upload, a `decide` plus mail phrased "stays off", a lane launch, disks left running, and lanes not launched.
- **"Off" is the normal resting state.** land-a-fold step 3 and qualify-an-encoder-fold step 3 land every change switched off, so "stays off" read as procedure and not as a scope cut.
- **More never-lines will not help.** release.md step 2 and records.md step 7 already said never move work out of a release (30 Nov), and miss 2 happened anyway.

## 2. Changes, most effective first

**A. One live decision per subject (misses 2, 3, 4, partly 1 and 6).** Retire these today with `--supersedes`:

| Subject | Keep | Retire |
|---|---|---|
| Order | MISSION | "GOAL TODAY…" |
| Play | MISSION's "parked on file" | "unparked… submission on 2 Dec". Merge the two parked titles into one. Park the Play promise due 3 Dec. |
| Meter | "switched on is in 8.6.0" | "The lead's call, not his words…" |
| JPEG XL logo | "final… 31 px longer (not as wide as the X)" | the other five |
| Phone test | "only the cells… 30 minutes is his cap" | "10 minutes or less" and "within 30 minutes" |
| Claude jobs | "since the usage reset (2 Dec 10:09)" | "At most one Opus" and "Permanent: one Sonnet" |
| Google Cloud | "He pays… never used again" | the other two |
| Neon | "as root with full access" | "as user neon" |
| Hooks, Video Shrinker logo, Watercolor logo | the later of each pair | the earlier |

- The logo row is my reading of his words at 02:03, 02:09 and 02:12 on 2 Dec. Confirm it against the shipped file, not by asking him.
- Three procedure lines still carry a retired side: new-lead-on-a-fresh-machine step 9 ("user neon"), land-a-fold step 1 and qualify-an-encoder-fold step 4 ("one Sonnet session").
- **Core change:** when `decide` finds a live decision on the same topics, it prints it with id and date. Without `--supersedes` or `--beside`, the pair appears under LOOSE ENDS in `now` until settled. A decision with no cite of his never outranks one with a cite.
- **Noise:** it prints only at a `decide` on that subject.

**B. The mission is one record, replaced the turn he reorders work (misses 3, 5).** This is the AGENTS.md diff below. In the core, `now` and ORDER print exactly one MISSION with the time of the cited words. It removes a stale line rather than adding one.

**C. His assets and chosen words are compared, not remembered (misses 1, 6, and the 1 Dec logos).**
- Keep one hash file per app, written only in a commit that quotes him. This is the idiom deploy-to-cloudflare step 4 already uses for `page.sha256`:
  `find <icon bundle> -type f | LC_ALL=C sort | xargs sha256sum > records/logos/<app>.sha256`
- Every packager runs `sha256sum --quiet -c` on the staged tree before signing or upload.
- His decided strings ("Lossless, no pixels changed. JPEG files restore exactly.") go into `check-app-words.mjs` as must-contain. I have not seen that script or the packagers, so this is a spec.
- **Noise:** silent unless the bytes differ.

**D. A release's scope is a list only he shortens (miss 2).**
- Each scope item is tagged with the release. Its `--done-when` reads "on by default and passes the matched-look bar", so "off" is simply not done.
- **Core change:** an `item update` that parks, declines or untags such an item prints the scope decision and the cited words verbatim, or "no words cited".
- **Core change:** `now` prints "8.6.0: N in scope, M not done".

**E. `now` shows what changed and what you hold.** It prints:
- the MISSION;
- WAITS, taken from parked items;
- decisions made or retired since this session's last `now`;
- decisions sharing a tag with items the caller holds.

Everything else is a count, reached by `brief`. Dates go on every line, newest first.

**F. An order with a deadline is an item with `--due`, not a decision (miss 5).**
- "Spend the whole Antigravity weekly allowance within 48 hours" is a title, so no due-time logic sees it. Record it as an item whose `--next` holds the last `/usage` reading.
- The wrapper diff below names dead lanes at `now`. start-of-a-session step 4 lists what to restart and omits lanes.

**G. Every paid resource is an open item naming its teardown (miss 4).** It closes only when the resource is deleted. Do the same once for each service that holds his card. windows-checks step 5 records an origin push that already spent private Actions minutes.

**H. Hooks (miss 7).**
- The timeout diff below.
- The words log stores Carbon's relayed returns as "Owner words"; most of the 2 Dec file is Carbon text. Have `hook prompt` mark a prompt starting with an uploaded zip as `source: relay`.
- My guess is the stop-hook nag comes from `git status`. If so, put the build outputs in `.git/info/exclude`.

## 3. Diffs and tests

Line numbers are counted by hand. The context lines are exact.

**Hook timeout.** `settings.json` stops prompt, send and stop at 60 s. The script gives node 100 s, so its "did not finish" line can never print.

```diff
--- a/handover/tools/records-hook.sh
+++ b/handover/tools/records-hook.sh
@@ -13,4 +13,7 @@
 cd "$W" || exit 0
-[ "$sub" = start ] && timeout 60 git pull -q --no-edit origin "$B" >/dev/null 2>&1
-timeout 100 node handover/tools/recollector.mjs hook "$sub" 2>&1 || echo "(recollector hook $sub did not finish: run it by hand)"
+# settings.json stops this script at 240 s on start and 60 s otherwise: node's own limit stays under that, or the
+# "did not finish" line below can never print.
+T=45
+[ "$sub" = start ] && T=150 && timeout 60 git pull -q --no-edit origin "$B" >/dev/null 2>&1
+timeout "$T" node handover/tools/recollector.mjs hook "$sub" 2>&1 || echo "(recollector hook $sub did not finish: run it by hand)"
 exit 0
```

- **Proof:** put a stub `node` that sleeps 300 first on PATH and run `bash records-hook.sh prompt`. The line prints at 45 s. Before the patch nothing prints inside 60 s.
- **Check first:** time the real hook once. If it is far under 45 s, this bug is latent only.

**Lanes that died.** This assumes each lane's process runs with its worktree as its working folder (neon-lanes step 5). Check with `readlink /proc/<agy pid>/cwd`.

```diff
--- a/handover/tools/recollector.mjs
+++ b/handover/tools/recollector.mjs
@@ -8,5 +8,5 @@
 //   - render: formats Rapier's table sections and app-section holder note in docs/open-work.md
 
-import {existsSync, readFileSync} from 'node:fs';
+import {existsSync, readFileSync, readdirSync, readlinkSync} from 'node:fs';
 import {dirname, join, resolve} from 'node:path';
 import {fileURLToPath} from 'node:url';
@@ -118,5 +118,23 @@
 };
 
+// Lanes (neon-lanes step 5) live in /home/user/lanes/<name> with carbon/BRIEF.md. One that has a brief and no process
+// in its folder stopped: after a restart nothing else says so.
+export function lanesDown(lanesDir = '/home/user/lanes', procDir = '/proc') {
+  if (!existsSync(lanesDir) || !existsSync(procDir)) return [];
+  const cwds = [];
+  for (const pid of readdirSync(procDir)) {
+    if (!/^\d+$/.test(pid) || pid === String(process.pid) || pid === String(process.ppid)) continue;
+    try { cwds.push(readlinkSync(join(procDir, pid, 'cwd'))); } catch { /* gone or not ours */ }
+  }
+  const down = readdirSync(lanesDir).filter(name => {
+    const dir = join(lanesDir, name);
+    return existsSync(join(dir, 'carbon', 'BRIEF.md')) && !cwds.some(c => c === dir || c.startsWith(`${dir}/`));
+  });
+  return down.length ? [`LANES with a brief and no running process: ${down.join(', ')}`] : [];
+}
+
 if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
-  await main(process.argv.slice(2), {root: REPO_ROOT, hooks: RAPIER_HOOKS});
+  const argv = process.argv.slice(2);
+  if (argv[0] === 'now') for (const line of lanesDown()) console.log(line);
+  await main(argv, {root: REPO_ROOT, hooks: RAPIER_HOOKS});
 }
```

Test, as `handover/tools/recollector-lanes.test.mjs`:

```js
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, mkdirSync, writeFileSync, symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {lanesDown} from './recollector.mjs';

test('a lane with a brief and no process is named; a running lane and the advisor are not', () => {
  const t = mkdtempSync(join(tmpdir(), 'lanes-'));
  for (const n of ['a', 'b']) {
    mkdirSync(join(t, 'lanes', n, 'carbon'), {recursive: true});
    writeFileSync(join(t, 'lanes', n, 'carbon', 'BRIEF.md'), '');
  }
  mkdirSync(join(t, 'lanes', 'advisor'), {recursive: true});
  mkdirSync(join(t, 'proc', '999999999'), {recursive: true});
  symlinkSync(join(t, 'lanes', 'a'), join(t, 'proc', '999999999', 'cwd'));
  assert.deepEqual(lanesDown(join(t, 'lanes'), join(t, 'proc')), ['LANES with a brief and no running process: b']);
});
```

It is silent when every lane runs or its worktree is removed, which this-machine step 2 already asks for.

**AGENTS.md.** This reshapes two bullets and adds none.

```diff
--- a/AGENTS.md
+++ b/AGENTS.md
@@ -21,5 +21,8 @@
 - Messages to him follow the `a-message-to-him` procedure. Times are AWST, read from the clock.
-- Keep to his order: read ORDER (his goal and what waits for it), which the prompt hook prints every turn. Only work that
-  serves the pinned GOAL starts (1 Dec: Sync was launched an hour after he said it comes after the apps and 8.6.0).
-  Nothing waits: a stopped session's work moves at once. Never end a turn idle.
+- Keep to his order. The MISSION is one record, his newest words on what comes first and what waits, and ORDER prints it
+  every turn. When he says what is first, later or parked, replace the MISSION that turn before any other work
+  (`recollector decide "MISSION: ..." --words <cite> --pin --supersedes <the old one>`) and park every item and promise
+  the old one kept live (1 Dec: Sync was launched an hour after he said it comes after the apps and 8.6.0. 2 Dec: a
+  day-old pinned goal still named Android and a Play lane was launched). Only work that serves the MISSION starts.
+  Nothing waits: a stopped session's work moves at once. Never end a turn idle.
 - Never add an automatic blocker to the tool or the hooks: the hooks show the goal, the procedures and his words, and you
@@ -28,4 +31,6 @@
 - A claim names its evidence. "Unchanged", "ready" and "done" are said only after the check the procedure names.
-- Decide, build, push and tell him after. A rapier-jxl release goes out only on his word. Never change what a person
-  sees without his word, asked with before and after pictures.
+- Decide, build, push and tell him after, except four things that are his alone and change only on his cited words:
+  what a release contains (a switch left off is out of the release), what comes first and what waits, anything he made
+  or chose (logos, icons, his wording), and anything that can bill him. A rapier-jxl release goes out only on his
+  word. Never change what a person sees without his word, asked with before and after pictures.
 - rapier-jxl is measured against libjxl 0.13.0 at a matched look on three meters, q90-98, never by effort names.
```

**Core acceptance tests, for `tool/recollector.test.mjs`.**
1. Two decisions on topic `play`, the second without flags: `brief play` prints the newer first with dates, and `now` LOOSE ENDS names both ids. After `--supersedes`, `brief play` prints one and LOOSE ENDS is empty.
2. Two `--pin` decisions on the mission: `now` prints exactly one, the newer.
3. A decision with no owner cite, on a subject that has a cited one: `brief` prints his first and marks the other "lead's call".
4. With 240 decisions, 3 changed in the last day and 2 sharing a tag with a held item: `now` prints 5 titles and "235 more".
5. `item update <id> --status parked` on an item tagged `8.6.0`: output holds the scope decision's title and "no words cited".
6. `hook prompt` on a prompt starting `@"…zip"`: stored `source: relay`, and never quoted as his.

**Asset test.** Flip one byte in a staged icon. The packager must exit non-zero and name the file.

## 4. What only the lead can do

1. When he says what is first, later or parked, replace the MISSION and park what it retires before any other work that turn.
2. Before recording a decision, read the cited words aloud against the title. If they do not say it, it is your call, and your call never touches the four things that are his.
3. When something in a release measures badly, the next act is a fix with a holder. Write no sentence about its state at release.
4. When a render of something he made looks wrong, send him the picture and change nothing.
5. After every restart, compaction or question from him, start lanes for every unheld mission item first, then answer. Build on public runners and job machines, because this machine holds two builds (this-machine step 10).
