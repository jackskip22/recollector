import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync, mkdtempSync, writeFileSync, existsSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {acts, forgetReads, historyFor, historyLines, jobText, runOnly} from './brief.mjs';

function ownRules(root, extra = {}) {
  const file = join(root, 'records', 'config.json');
  const {platforms, ...before} = JSON.parse(readFileSync(new URL('./own-rules.fixture.json', import.meta.url), 'utf8'));
  const had = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  mkdirSync(join(root, 'records'), {recursive: true});
  writeFileSync(file, JSON.stringify({...had, platforms, before: {...had.before, ...before}, ...extra}));
}

const cfg = {recordsDir: 'records', timezone: 'UTC', views: [], areas: ['team'], raw: {platforms: JSON.parse(readFileSync(new URL('./own-rules.fixture.json', import.meta.url), 'utf8')).platforms}};
const NOW = Date.parse('2026-12-12T12:00:00Z');
function root() {
  const r = mkdtempSync(join(tmpdir(), 'history-'));
  for (const d of ['procedures', 'words', 'work', 'decisions', 'lanes', 'archive/decisions']) mkdirSync(join(r, 'records', d), {recursive: true});
  execFileSync('git', ['init', '-q'], {cwd: r});
  ownRules(r);
  writeFileSync(join(r, 'records/procedures/product-tuner.md'), '---\nid: product-tuner\ntitle: Tuner\nspec: tuner\nnames: Tuner App\n---\n1. Build it.\n');
  writeFileSync(join(r, 'records/words/2026-12-11.md'), '---\ndate: 2026-12-11\n---\n## w-sub\ntime: 2026-12-11 22:14 AWST\nsource: prompt\n\n> tuner app submitted to play now\n\n## w-lab\ntime: 2026-12-11 09:00 AWST\nsource: prompt\n\n> yes test the iphone apps in the device lab\n');
  writeFileSync(join(r, 'records/lanes/landed.tsv'), '2026-12-11 20:00 AWST\tand\tTuner App Android save fix\tmerged app/next 1234abc\n2026-12-11 20:30 AWST\tjxl\tencoder speed\tbanked\n');
  writeFileSync(join(r, 'records/shipped.tsv'), '# stamp\twhat shipped\tcommit\thome branch\tsaved stamp\n2026-12-11 21:00 AWST\tTuner App Android AAB to Play\tabc\tapp/next\t\n');
  writeFileSync(join(r, 'records/work/tuner-android.md'), '---\nid: tuner-android\ntitle: Tuner App for Android\nstatus: running\nnext: wait on Play review\n---\n');
  writeFileSync(join(r, 'records/work/iphone-lab.md'), '---\nid: iphone-lab\ntitle: iOS apps work on a real iPhone\nstatus: open\nnext: simulator journeys\nwords: 2026-12-11#w-lab\n---\n## Log\n\n- 2026-12-11 09:30 AWST: device run 1: the Add menu did not open\n- 2026-12-12 09:00 AWST: simulator journey passes\n');
  writeFileSync(join(r, 'records/procedures/apple.md'), '---\nid: apple\ntitle: Build and check Apple apps\nwhen: apple, ios, iphone, testflight\n---\n1. Build on the runner.\n2. Run the journey on real devices in the device lab before TestFlight.\n');
  writeFileSync(join(r, 'records/procedures/ios-design.md'), '---\nid: ios-design\ntitle: Design a native Apple app\nwhen: ios design, liquid glass\n---\n1. Draw it.\n');
  writeFileSync(join(r, 'records/procedures/mail.md'), '---\nid: mail\ntitle: Team mail\nwhen: mail, work\n---\n1. Send it.\n');
  return r;
}
const brief = text => ({tool_name: 'mcp__claude-code-remote__create_session', tool_input: {prompt: text}});

test("work on a product prints its history: his status word, what landed and shipped, what is open", () => {
  const lines = historyLines(root(), cfg, 'Fix the Tuner App Android save', {nowMs: NOW});
  assert.match(lines[0], /^HISTORY OF TUNER APP BEFORE THIS WORK/);
  assert.match(lines[1], /\(STATUS\): "tuner app submitted to play now" \(2026-12-11#w-sub\)/);
  assert.match(lines.join('\n'), /- landed 2026-12-11 20:00 AWST: Tuner App Android save fix \(merged app\/next 1234abc\)/);
  assert.match(lines.join('\n'), /- shipped 2026-12-11 21:00 AWST: Tuner App Android AAB to Play/);
  assert.match(lines.join('\n'), /- open tuner-android \(running, nobody\): Tuner App for Android, next: wait on Play review/);
  assert.deepEqual(historyLines(root(), cfg, 'the Door logger'), []);
});

test('work on a platform prints its procedure in full first, then the newest problem in an open log', () => {
  const text = historyLines(root(), cfg, 'make the iPhone apps work', {nowMs: NOW}).join('\n');
  assert.match(text, /^HOW IOS APPS WORK IS DONE: PROCEDURE apple \(Build and check Apple apps\)[^]*2\. Run the journey on real devices in the device lab before TestFlight\./);
  assert.match(text, /Also for iOS apps: Design a native Apple app \(records\/procedures\/ios-design\.md\)\nHISTORY OF IOS APPS/);
  assert.doesNotMatch(text, /Team mail/);
  assert.match(text, /- open iphone-lab \(open, nobody\): iOS apps work on a real iPhone, next: simulator journeys\n {2}newest problem in its log: 2026-12-11 09:30 AWST: device run 1: the Add menu did not open/);
});

test('his message or a job handed out names the product in one line, once a session, and never for other calls', () => {
  const r = root();
  assert.match(historyFor(r, cfg, brief('NEW9: redo the Tuner App save'), {nowMs: NOW}), /^PRODUCT RULES AND HISTORY FOR THIS \(read before the work unless you have this session\): recollector about tuner$/m);
  assert.doesNotMatch(historyFor(r, cfg, brief('NEW9: redo the Tuner App save'), {nowMs: NOW}), /HISTORY OF TUNER APP/);
  assert.equal(historyFor(r, cfg, {prompt: 'and the Tuner App hints'}, {nowMs: NOW + 60e3}), '');
  assert.equal(historyFor(r, cfg, {prompt: 'and the Tuner App hints'}, {nowMs: NOW + 11 * 60e3}), '');
  assert.match(historyFor(r, cfg, {prompt: 'and the Tuner App hints', session_id: 'next'}, {nowMs: NOW + 12 * 60e3}), /recollector about tuner/);
  const r2 = root();
  assert.equal(historyFor(r2, cfg, {tool_name: 'Bash', tool_input: {command: 'grep -r "Tuner App" src'}}, {nowMs: NOW}), '');
  assert.equal(historyFor(r2, cfg, {tool_name: 'Write', tool_input: {file_path: 'src/tuner.js', content: 'Tuner App'}}, {nowMs: NOW}), '');
  assert.match(historyFor(r2, cfg, {tool_name: 'Write', tool_input: {file_path: 'packets/new9.md', content: 'Tuner App save'}}, {nowMs: NOW}), /recollector about tuner/);
});
test('a job is a message, a new session, a brief or packet file, or a mail to a job, never mail to the lead', () => {
  assert.ok(jobText({tool_name: 'mcp__claude-code-remote__create_session', tool_input: {prompt: 'build it'}}));
  assert.ok(jobText({tool_name: 'Bash', tool_input: {command: 'git update-index --cacheinfo 100644,$B,mail/ig5/x.md'}}));
  assert.ok(jobText({tool_name: 'Bash', tool_input: {command: 'cat > briefs/new9.md'}}));
  assert.equal(jobText({tool_name: 'Bash', tool_input: {command: 'git update-index --cacheinfo 100644,$B,mail/lead/x.md'}}), '');
  assert.equal(jobText({tool_name: 'Edit', tool_input: {file_path: 'docs/open-work.md', new_string: 'x'}}), '');
});

test('open work on a product matches by stems over title/tags/where, oldest first, capped at 5 with + N more', () => {
  const r = root();
  writeFileSync(join(r, 'records/work/heic.md'), '---\nid: heic\ntitle: HEIC on every host: libheif for the website and the desktop apps\nstatus: open\nholder: lead\ntags: Tuner App\nnext: bundle libheif\nupdated: 2026-12-01 09:00 UTC\n---\n');
  writeFileSync(join(r, 'records/work/where-hit.md'), '---\nid: where-hit\ntitle: Audio buffer clipping\nstatus: open\nholder: bob\nwhere: repo/tuner-app/audio.js\nupdated: 2026-12-02 09:00 UTC\n---\n');
  for (const n of [1, 2, 3, 4]) {
    writeFileSync(join(r, `records/work/tuner-${n}.md`), `---\nid: tuner-${n}\ntitle: Tuner App fault ${n}\nstatus: open\nupdated: 2026-12-0${n + 2} 09:00 UTC\n---\n`);
  }
  const text = historyLines(r, cfg, 'Fix the Tuner App', {nowMs: NOW}).join('\n');
  assert.match(text, /OPEN WORK ON TUNER APP \(7, oldest first\):/);
  const openBlock = text.slice(text.indexOf('OPEN WORK ON TUNER APP'));
  const shown = openBlock.split('\n').filter(l => l.startsWith('- open '));
  assert.equal(shown.length, 5, openBlock);
  assert.match(shown[0], /^- open tuner-android /);
  assert.match(shown[1], /^- open heic \(open, lead, 1 Dec 09:00\): HEIC on every host/);
  assert.match(shown[2], /^- open where-hit \(open, bob, 2 Dec 09:00\): Audio buffer clipping/);
  assert.match(shown[3], /^- open tuner-1 /);
  assert.match(shown[4], /^- open tuner-2 /);
  assert.match(openBlock, / {2}\+ 2 more: recollector about tuner$/);
  const full = historyLines(r, cfg, 'Fix the Tuner App', {nowMs: NOW, full: true}).join('\n');
  assert.equal(full.split('\n').filter(l => l.startsWith('- open ')).length, 7);
  assert.doesNotMatch(full, /\+ \d+ more:/);
});

test('a product with no spec procedure (e.g. JPEG XL for Obsidian) matches all live items by stems, oldest first, under HOOK_BUDGET', () => {
  const r = root();
  for (let i = 1; i <= 7; i++) {
    writeFileSync(join(r, `records/work/obs-${i}.md`), `---\nid: obs-${i}\ntitle: JPEG XL for Obsidian item ${i}\nstatus: open\nholder: lead\nupdated: 2026-12-0${i} 10:00 UTC\nnext: step ${i}\n---\n`);
  }
  writeFileSync(join(r, 'records/work/heic-obs.md'), '---\nid: heic-obs\ntitle: HEIC decoder on demand\nstatus: open\nholder: lead\ntags: JPEG XL for Obsidian\nupdated: 2026-11-30 08:00 UTC\nnext: bundle libheif\n---\n');
  writeFileSync(join(r, 'records/work/jxl-ios.md'), '---\nid: jxl-ios\ntitle: JPEG XL for iOS share sheet\nstatus: open\nholder: lead\nupdated: 2026-11-29 08:00 UTC\n---\n');

  const lines = historyLines(r, cfg, 'JPEG XL for Obsidian', {nowMs: NOW});
  const text = lines.join('\n');
  assert.ok(text.length < 9000, `must stay under HOOK_BUDGET, got ${text.length}`);
  assert.match(text, /^OPEN WORK ON JPEG XL FOR OBSIDIAN \(8, oldest first\):/);
  const shown = lines.filter(l => l.startsWith('- open '));
  assert.equal(shown.length, 5, text);
  assert.match(shown[0], /^- open heic-obs \(open, lead, 30 Nov 08:00\): HEIC decoder on demand/);
  assert.match(shown[1], /^- open obs-1 /);
  assert.doesNotMatch(text, /jxl-ios/, 'JPEG XL for iOS must not leak into JPEG XL for Obsidian');
  assert.match(text, / {2}\+ 3 more: recollector about JPEG XL for Obsidian$/);

});

test('a procedure named under another topic\'s "Also for" still prints in full for its own topic', () => {
  const r = root();
  writeFileSync(join(r, 'records/procedures/apple.md'), '---\nid: apple\ntitle: Build and check Apple apps\nwhen: apple, ios, iphone, testflight, tuner app ios\n---\n1. Build on the runner.\n2. Run the journey on real devices in the device lab.\n');
  writeFileSync(join(r, 'records/procedures/tuner-apps.md'), '---\nid: tuner-apps\ntitle: Tuner apps on every platform\nwhen: tuner app, tuner app ios\n---\n1. One source.\n');
  const text = historyLines(r, cfg, 'Fix the Tuner App journey on iOS', {nowMs: NOW}).join('\n');
  assert.match(text, /Also for Tuner App:[^\n]*Build and check Apple apps/);
  assert.match(text, /HOW IOS APPS WORK IS DONE: PROCEDURE apple \(Build and check Apple apps\)[^]*2\. Run the journey on real devices in the device lab\./);
});

test('a message to a helper names the procedure its words name, in one line, never pasted whole (17 Dec 20:49)', () => {
  const r = root();
  writeFileSync(join(r, 'records/procedures/antigravity.md'), '---\nid: antigravity\ntitle: Antigravity: how we run it\nowner: the lead\nwhen: antigravity, anti-gravity, neon, gemini quota\non: lane-brief.sh, /\\bagy\\b/\n---\n1. Brief it.\n5. Never conserve Antigravity: no lane waits for quota.\n');
  const out = historyFor(r, cfg, brief('Open four Neon lanes. Start two now and the rest once the Gemini quota leaves room.'), {nowMs: NOW});
  assert.equal(out, 'PROCEDURE FOR THIS (read it before the work unless you have this session): Antigravity: how we run it (records/procedures/antigravity.md, owner the lead)');
  assert.equal(historyFor(r, cfg, brief('two more Neon lanes on the Gemini quota'), {nowMs: NOW + 60e3}), '');
  assert.equal(historyFor(r, cfg, brief('two more Neon lanes on the Gemini quota'), {nowMs: NOW + 11 * 60e3}), '');
  assert.match(historyFor(r, cfg, {...brief('two more Neon lanes on the Gemini quota'), session_id: 'next'}, {nowMs: NOW + 12 * 60e3}), /PROCEDURE FOR THIS[^\n]*antigravity\.md/);
});

test('a procedure read is not named again for two hours, and a new session or compaction forgets the read', () => {
  const r = root();
  writeFileSync(join(r, 'records/procedures/antigravity.md'), '---\nid: antigravity\ntitle: Antigravity\nwhen: neon\n---\n5. No reserve.\n');
  assert.equal(historyFor(r, cfg, {tool_name: 'Read', tool_input: {file_path: join(r, 'records/procedures/antigravity.md')}}, {nowMs: NOW}), '');
  assert.equal(historyFor(r, cfg, brief('two Neon lanes'), {nowMs: NOW + 60e3}), '');
  assert.equal(historyFor(r, cfg, brief('two Neon lanes'), {nowMs: NOW + 119 * 60e3}), '');
  assert.match(historyFor(r, cfg, brief('two Neon lanes'), {nowMs: NOW + 121 * 60e3}), /PROCEDURE FOR THIS/);
  historyFor(r, cfg, {tool_name: 'Bash', tool_input: {command: 'node tool/recollector.mjs about neon lanes'}}, {nowMs: NOW + 130 * 60e3});
  assert.equal(historyFor(r, cfg, brief('two Neon lanes'), {nowMs: NOW + 150 * 60e3}), '');
  forgetReads(r);
  assert.match(historyFor(r, cfg, brief('two Neon lanes'), {nowMs: NOW + 151 * 60e3}), /PROCEDURE FOR THIS/);
});
test('a message to a job already running draws no procedure or history line, whatever it names', () => {
  const r = root();
  writeFileSync(join(r, 'records/procedures/antigravity.md'), '---\nid: antigravity\ntitle: Antigravity\nwhen: neon, gemini quota\n---\n1. x.\n');
  assert.equal(historyFor(r, cfg, {tool_name: 'mcp__claude-code-remote__send_message', tool_input: {message: 'Two more Neon lanes for the Tuner App, the Gemini quota allows it.'}}, {nowMs: NOW}), '');
});

test('a command names the procedure that owns the tool it runs, and nothing for other commands', () => {
  const r = root();
  writeFileSync(join(r, 'records/procedures/antigravity.md'), '---\nid: antigravity\ntitle: Antigravity\nwhen: neon, lane\non: lane-brief.sh, /\\bagy\\b/\n---\n5. No reserve.\n');
  const bash = command => ({tool_name: 'Bash', tool_input: {command}});
  assert.match(historyFor(r, cfg, bash('bash handover/tools/lead/lane-brief.sh ios-code main base BRIEF.md'), {nowMs: NOW}), /PROCEDURE FOR THIS[^\n]*antigravity\.md/);
  assert.equal(historyFor(r, cfg, bash('agy -p /usage'), {nowMs: NOW + 5 * 60e3}), '');
  assert.equal(historyFor(r, cfg, bash('agy -p /usage'), {nowMs: NOW + 11 * 60e3}), '');
  assert.match(historyFor(r, cfg, {...bash('agy -p /usage'), session_id: 'next'}, {nowMs: NOW + 12 * 60e3}), /antigravity\.md/);
  assert.doesNotMatch(historyFor(r, cfg, bash('agy -p /usage'), {nowMs: NOW + 30 * 60e3}), /No reserve/);
  assert.equal(historyFor(r, cfg, bash('git log --oneline -3 # neon lane notes'), {nowMs: NOW + 200 * 60e3}), '');
});
test('one word of a procedure\'s own names it: a reminder that it exists, not the page', () => {
  const r = root();
  writeFileSync(join(r, 'records/procedures/antigravity.md'), '---\nid: antigravity\ntitle: Antigravity\nwhen: anti gravity, neon\n---\n5. No reserve.\n');
  const out = historyFor(r, cfg, {prompt: 'how is anti-gravity going'}, {nowMs: NOW});
  assert.match(out, /^PROCEDURE FOR THIS[^\n]*Antigravity \(records\/procedures\/antigravity\.md\)$/m);
  assert.doesNotMatch(out, /No reserve/);
});
test('his message that repeats a decision of an earlier day says so, once a session', () => {
  const r = root();
  writeFileSync(join(r, 'records/decisions/use-it-up.md'), '---\nid: use-it-up\ntitle: Never conserve the Antigravity quota: use it from 100 percent to 0 percent, no lane waits to save it\nstatus: live\nwords: 2026-12-11#w-a, 2026-12-15#w-b\nupdated: 2026-12-15 10:00 AWST\n---\n> "use it up"\n');
  const said = {prompt: 'never conserve the antigravity quota, use it from 100 percent to 0 percent, no lane waits'};
  const out = historyFor(r, cfg, said, {nowMs: NOW});
  assert.match(out, /^SAID BEFORE[^\n]*Never conserve the Antigravity quota[^\n]*\[use-it-up, owner words 2x since 2026-12-11\]$/m);
  assert.doesNotMatch(historyFor(r, cfg, said, {nowMs: NOW + 60e3}), /SAID BEFORE/);
  assert.doesNotMatch(historyFor(r, cfg, {prompt: 'the tuner app hints'}, {nowMs: NOW + 20 * 60e3}), /SAID BEFORE/);
});

test('a message the lead sends on a subject a live decision settles shows the decision first, one line, once a session', () => {
  const r = root();
  writeFileSync(join(r, 'records/decisions/traffic.md'), '---\nid: traffic\ntitle: ChatGPT traffic since 16 Dec is not a fault: the drop after it is one heavy user who stopped\nstatus: live\nwords: 2026-12-17#w-1\n---\n');
  const send = {tool_name: 'mcp__claude-code-remote__send_message', tool_input: {message: 'Find why ChatGPT traffic dropped since 16 Dec: is it a fault or one heavy user who stopped?'}};
  const out = historyFor(r, cfg, send, {nowMs: NOW});
  assert.match(out, /^DECIDED BEFORE: ChatGPT traffic since 16 Dec is not a fault[^\n]*\[traffic\]$/);
  assert.doesNotMatch(historyFor(r, cfg, send, {nowMs: NOW + 60 * 60e3}), /DECIDED BEFORE/);
  forgetReads(r);
  assert.doesNotMatch(historyFor(r, cfg, send, {nowMs: NOW + 61 * 60e3}), /DECIDED BEFORE/, 'a compaction does not repeat it');
});

test('a command matches by what it runs, not by the here-document text it writes', () => {
  assert.equal(runOnly("cat > t.mjs <<'EOF'\nrun land.sh here\nEOF\nnode --test t.mjs"), "cat > t.mjs <<EOF\nnode --test t.mjs");
  assert.equal(runOnly('bash land.sh check wt'), 'bash land.sh check wt');
  const r = root();
  writeFileSync(join(r, 'records/procedures/land.md'), '---\nid: land\ntitle: Land\non: land.sh\n---\n1. Check.\n');
  const bash = command => ({tool_name: 'Bash', tool_input: {command}});
  assert.equal(historyFor(r, cfg, bash("cat > t.mjs <<'EOF'\nbash land.sh check\nEOF"), {nowMs: NOW}), '');
  assert.match(historyFor(r, cfg, bash('bash land.sh check wt'), {nowMs: NOW}), /PROCEDURE FOR THIS[^\n]*land\.md/);
});

test('a message carrying an upload names no rule and no procedure: its words are the worker report', () => {
  const r = root();
  writeFileSync(join(r, 'records/procedures/antigravity.md'), '---\nid: antigravity\ntitle: Antigravity\nwhen: host, runner, quota\n---\n5. No reserve.\n');
  writeFileSync(join(r, 'records/decisions/use-it-up.md'), '---\nid: use-it-up\ntitle: Never conserve the Antigravity quota: use it from 100 percent to 0 percent, no lane waits to save it\nstatus: live\nwords: 2026-12-11#w-a\n---\n');
  const out = historyFor(r, cfg, {prompt: '@"/up/x-return-1.zip" never conserve the antigravity quota, use it from 100 percent to 0 percent, no lane waits, host runners'}, {nowMs: NOW});
  assert.doesNotMatch(out, /SAID BEFORE|PROCEDURE antigravity/);
});

test('a command that only reads draws no procedure: a sed, grep, ls or cat of its tool is not running it', () => {
  const r = root();
  writeFileSync(join(r, 'records/procedures/land.md'), '---\nid: land\ntitle: Land\non: land.sh\n---\n1. Check.\n');
  const bash = command => historyFor(r, cfg, {tool_name: 'Bash', tool_input: {command}}, {nowMs: NOW});
  for (const looking of ['cd /x && sed -n 1,9p tools/land.sh | cut -c1-80', 'ls tools/land.sh 2>&1 | head; grep -n "a|b; land.sh" land.sh 2>/dev/null', 'git -C /x log --oneline -3 -- land.sh', 'for f in *; do cat land.sh; done', 'C=$(grep -c x land.sh); echo $C']) assert.equal(bash(looking), '', looking);
  assert.equal(acts('cat a.txt > b.txt'), 'cat a.txt > b.txt');
  assert.equal(acts("sed -i 's/a/b/' land.sh"), "sed -i 's/a/b/' land.sh");
  assert.match(bash('cd /x && bash tools/land.sh check wt 2>&1 | tail -3'), /PROCEDURE FOR THIS[^\n]*land\.md/);
});
