// These tests are the enforcement behind the privacy claims in the README.
// If one of them fails, a claim has stopped being true.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidence, add, check, status, decline, lessons, resolve, setup, disclosure, redact, loadLocal, stateDir, OPTIONS } from '../skills/retro-ledger/scripts/ledger.mjs';
import { SCRIPT, at, history, ctxFor, claudeHome, copilotHome } from './helpers.mjs';
import { emptyHome, write } from './helpers.mjs';

const SCRIPTS = fileURLToPath(new URL('../skills/retro-ledger/scripts/', import.meta.url));
const sources = fs.readdirSync(SCRIPTS).map((name) => ({ name, code: fs.readFileSync(path.join(SCRIPTS, name), 'utf8') }));
const window = [at('2026-11-01'), at('2026-11-30')];
// Phrases that appear only in the session fixtures, by the option that would share them.
const TEXT = {
  corrections: ['existing Input component', 'the test is right', 'touch the API layer', 'no, shorter'],
  requests: ['add a search box', 'fix the failing test', 'rename the helper', 'add paging to the list', 'write the changelog', 'bump the version'],
  errors: ['no such file or directory', 'context mismatch in list.js'],
};
const TYPED = Object.values(TEXT).flat();

// Every file and folder under a directory, with size and modified time.
function snapshot(dir) {
  const out = {};
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.name === '.git') continue;
      if (entry.isDirectory()) walk(full);
      else { const st = fs.statSync(full); out[path.relative(dir, full)] = `${st.size}:${st.mtimeMs}`; }
    }
  };
  walk(dir);
  return out;
}

test('the scripts import nothing but local, built-in modules', () => {
  // node:crypto is used only to name the per-machine folder after a hash of the repository's path.
  const allowed = new Set(['node:child_process', 'node:crypto', 'node:fs', 'node:os', 'node:path', 'node:url', './sources.mjs']);
  for (const { name, code } of sources) {
    const imported = [...code.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\s*\(\s*['"]([^'"]+)['"]|\brequire\s*\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2] ?? m[3]);
    assert.ok(imported.length > 0, `${name}: no imports found, the check is not looking at the right thing`);
    for (const module of imported) assert.ok(allowed.has(module), `${name} imports ${module}`);
  }
});

test('the scripts contain no network code', () => {
  const banned = /\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\s*\(|\bnew\s+(WebSocket|EventSource)\b|\b(https?|net|tls|dgram|dns|http2|inspector|worker_threads|cluster)\b['"]|https?:\/\//;
  for (const { name, code } of sources) assert.equal(banned.test(code), false, `${name} matches ${banned}`);
});

test('the only programs the scripts can run are git log and the opt-in deja source', () => {
  const all = sources.map((x) => x.code).join('\n');
  const calls = [...all.matchAll(/\b(execFileSync|execSync|exec|execFile|spawn|spawnSync|fork)\s*\(/g)];
  assert.equal(calls.length, 2);
  assert.match(all, /execFileSync\(\s*'git',\s*\['-C', repo, 'log',/);
  // The other call is inside the deja source, which test/deja.test.mjs shows is never run unless enabled.
  assert.match(all, /execFileSync\(command, \[\.\.\.prefix, \.\.\.args\]/);
  assert.equal(/\beval\s*\(|new Function\b|process\.binding|\bdlopen\b/.test(all), false);
});

test('every command writes inside .retro/ and its own folder for this repository, and nowhere else', () => {
  const repo = history();
  const home = copilotHome(repo, claudeHome(repo));
  const ctx = ctxFor(repo, home);
  const homeBefore = snapshot(home);
  const repoBefore = snapshot(repo);
  setup(ctx, at('2026-11-01'), { share: 'all' });
  disclosure(ctx);
  evidence(ctx, ...window);
  add(ctx, at('2026-11-01'), { friction: 'Typos needed follow-up commits', file: 'CLAUDE.md', summary: 'Spell check first', signal: 'commit-message', pattern: 'typo' });
  add(ctx, at('2026-11-01'), { friction: 'Agent rebuilt a component that exists', file: 'CLAUDE.md', summary: 'Look in src/ui first', signal: 'transcript', pattern: 'existing' });
  check(ctx, at('2026-11-29'));
  status(ctx, at('2026-11-29'));
  decline(ctx, at('2026-11-29'), { friction: 'Slow test runs', summary: 'Run only changed tests', reason: 'Too risky for this codebase', kind: 'instruction' });
  resolve(ctx, 'R-001', 'kept', { today: at('2026-11-29'), reason: 'Fix-ups stopped' });
  lessons(ctx);
  execFileSync('node', [SCRIPT, 'list', '--repo', repo], { env: { ...process.env, RETRO_LEDGER_HOME: home } });
  // In the home folder, only the two files in the per-machine folder are new, and nothing else changed.
  const state = path.relative(home, stateDir(ctx));
  assert.ok(state.startsWith(path.join('.config', 'retro-ledger', 'repos') + path.sep), state);
  const homeAfter = snapshot(home);
  assert.deepEqual(Object.keys(homeAfter).filter((f) => !(f in homeBefore)).sort(), [path.join(state, 'audit.jsonl'), path.join(state, 'local.json')]);
  for (const [file, stamp] of Object.entries(homeBefore)) assert.equal(homeAfter[file], stamp, `${file} in the home folder was modified`);
  const added = Object.keys(snapshot(repo)).filter((f) => !(f in repoBefore)).sort();
  assert.deepEqual(added, ['.retro/.gitignore', '.retro/audit.jsonl', '.retro/ledger.json'].map((f) => f.split('/').join(path.sep)));
  for (const [file, stamp] of Object.entries(repoBefore)) assert.equal(snapshot(repo)[file], stamp, `${file} was modified`);
});

test('with every option off, no text from any session is printed', () => {
  const repo = history();
  const ctx = ctxFor(repo, copilotHome(repo, claudeHome(repo)));
  const printed = JSON.stringify([setup(ctx, at('2026-11-29')), evidence(ctx, ...window), disclosure(ctx)]);
  for (const phrase of TYPED) assert.equal(printed.includes(phrase), false, `"${phrase}" was printed with every option off`);
  assert.deepEqual(loadLocal(ctx).share, { corrections: false, requests: false, errors: false });
  assert.equal(evidence(ctx, ...window).size.ofWhichSessionText, 0);
});

test('each option shares its own kind of text and nothing else', () => {
  for (const id of Object.keys(OPTIONS)) {
    const repo = history();
    const ctx = ctxFor(repo, copilotHome(repo, claudeHome(repo)));
    setup(ctx, at('2026-11-29'), { share: id });
    const report = evidence(ctx, ...window);
    const printed = JSON.stringify(report);
    for (const phrase of TEXT[id]) assert.ok(printed.includes(phrase), `${id} on, but "${phrase}" is missing`);
    for (const other of Object.keys(OPTIONS).filter((x) => x !== id)) {
      assert.equal(report.sessions.shared[other], 'off');
      // "add a search box" style requests can also be corrections in real data; the fixtures keep them apart.
      for (const phrase of TEXT[other]) assert.equal(printed.includes(phrase), false, `${id} on, but "${phrase}" (${other}) was printed`);
    }
    assert.ok(report.size.ofWhichSessionText > 0);
    assert.ok(report.size.approxTokens > report.size.ofWhichSessionText);
  }
});

test('setup explains each option, estimates its cost, and asks only until the user has answered', () => {
  const repo = history();
  const ctx = ctxFor(repo, copilotHome(repo, claudeHome(repo)));
  const first = setup(ctx, at('2026-11-20')); // the fixture sessions fall in the 14 days before this
  assert.equal(first.offerOptions, true);
  assert.match(first.optionsNote, /model enabled in the user's tool and uses some of their tokens/);
  assert.deepEqual(first.options.map((o) => [o.id, o.on]), [['corrections', false], ['requests', false], ['errors', false]]);
  for (const option of first.options) {
    assert.ok(option.shares && option.improves);
    assert.ok(option.approxTokensPerRetro > 0, `${option.id} has no estimate`);
    assert.ok(option.atMostTokens >= option.approxTokensPerRetro);
    assert.equal(JSON.stringify(option).match(new RegExp(TYPED.join('|'))), null);
  }
  assert.equal(setup(ctx, at('2026-11-29')).offerOptions, true); // not answered yet

  const chosen = setup(ctx, at('2026-11-29'), { share: 'corrections,errors' });
  assert.equal(chosen.offerOptions, false);
  assert.deepEqual(chosen.options.map((o) => o.on), [true, false, true]);
  assert.deepEqual(chosen.disclosure.sharing, { corrections: 'on', requests: 'off', errors: 'on' });
  assert.equal(chosen.disclosure.printsToTheAgent.length, 3);
  assert.deepEqual(setup(ctx, at('2026-11-29')).options.map((o) => o.on), [true, false, true]); // a plain re-run keeps the choice
  assert.deepEqual(setup(ctx, at('2026-11-29'), { unshare: 'errors' }).options.map((o) => o.on), [true, false, false]);

  const declined = ctxFor(history());
  const none = setup(declined, at('2026-11-29'), { share: 'none' });
  assert.equal(none.offerOptions, false);
  assert.deepEqual(none.options.map((o) => o.approxTokensPerRetro), [null, null, null]); // no sessions to estimate from
  assert.deepEqual(none.options.map((o) => o.atMostTokens), [1200, 1400, 1400]);
  assert.deepEqual(loadLocal(declined).share, { corrections: false, requests: false, errors: false });
  assert.throws(() => setup(ctx, at('2026-11-29'), { share: 'everything' }), /Unknown option/);
  assert.throws(() => setup(ctx, at('2026-11-29'), { share: true }), /Unknown option/);
});

test('shared text is capped in number and length', () => {
  const repo = history();
  const home = claudeHome(repo);
  const dir = fs.readdirSync(path.join(home, '.claude', 'projects')).map((d) => path.join(home, '.claude', 'projects', d))[0];
  for (let i = 0; i < 30; i++) {
    fs.writeFileSync(path.join(dir, `many${i}.jsonl`), JSON.stringify({ timestamp: '2026-11-20T09:00:00Z', type: 'user', message: { role: 'user', content: `no, ${'please keep it '.repeat(40)} ${i}` } }) + '\n');
  }
  const ctx = ctxFor(repo, home);
  setup(ctx, at('2026-11-29'), { share: 'all' });
  const { shared } = evidence(ctx, ...window).sessions;
  assert.equal(shared.corrections.length, 20);
  assert.equal(shared.requests.length, 20);
  assert.ok(shared.corrections.every((c) => c.text.length <= 160));
  assert.ok(shared.requests.every((c) => c.text.length <= 200));
});

test('the files it writes never contain what the user typed', () => {
  const repo = history();
  const ctx = ctxFor(repo, copilotHome(repo, claudeHome(repo)));
  setup(ctx, at('2026-11-01'), { share: 'all' });
  evidence(ctx, ...window);
  add(ctx, at('2026-11-01'), { friction: 'Agent rebuilt a component that exists', file: 'CLAUDE.md', summary: 'Look in src/ui first', signal: 'transcript', pattern: 'component' });
  check(ctx, at('2026-11-29'), { all: true });
  const written = [
    ...['ledger.json', 'audit.jsonl', '.gitignore'].map((f) => path.join(repo, '.retro', f)),
    ...['local.json', 'audit.jsonl'].map((f) => path.join(stateDir(ctx), f)),
  ].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  for (const phrase of TYPED) assert.equal(written.includes(phrase), false, `"${phrase}" was written to a file`);
});

test('add refuses a description that copies text from a session', () => {
  const repo = history();
  const ctx = ctxFor(repo, claudeHome(repo));
  const quote = { file: 'CLAUDE.md', summary: 'Reuse components', signal: 'manual' };
  assert.throws(() => add(ctx, at('2026-11-29'), { ...quote, friction: 'User said: "No, use the existing Input component"' }), /own words/);
  assert.equal(fs.existsSync(path.join(repo, '.retro', 'ledger.json')), false);
  assert.throws(() => add(ctx, at('2026-11-29'), { ...quote, friction: 'Fails with ENOENT: no such file or directory, open src/missing.js' }), /own words/);
  add(ctx, at('2026-11-29'), { ...quote, friction: 'Agent built a new input when one existed' });
});

test('excerpts have credentials and addresses removed', () => {
  const cleaned = redact('no, use ghp_abcdefghijklmnopqrstuvwxyz0123 and sk-proj-abcdefghijklmnop, mail sam@example.com, jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.abcdEFGH1234 hash 0123456789abcdef0123456789abcdef01234567');
  assert.equal(cleaned, 'no, use [redacted] and [redacted], mail [redacted], jwt [redacted] hash [redacted]');
  assert.equal(redact('-----BEGIN RSA PRIVATE KEY-----\nMIIEow\n-----END RSA PRIVATE KEY----- ok'), '[redacted] ok');
  assert.equal(redact('no, keep the old name'), 'no, keep the old name');
});

test('disclosure names every folder that is read and every file that is written', () => {
  const repo = history();
  const home = copilotHome(repo, claudeHome(repo));
  const ctx = ctxFor(repo, home);
  const report = disclosure(ctx);
  assert.match(report.network, /^None\./);
  assert.deepEqual(report.runs, ['git log (read-only), on this repository']);
  assert.equal(report.reads.length, 7);
  assert.match(report.reads[2], /your choices and the audit log for this repository, on this machine/);
  assert.match(report.reads[3], /Files in this repository that the ledger names/);
  assert.match(report.reads[4], /playbook\.json \(the playbook that ships with the skill\)/);
  assert.ok(report.reads.some((r) => r.startsWith(path.join(home, '.claude', 'projects')) && r.includes('Claude Code')));
  assert.ok(report.reads.some((r) => r.includes(path.join('workspaceStorage', 'aaa111')) && r.includes('Copilot')));
  assert.equal(report.looksFor.length, 7);
  assert.ok(report.looksFor.slice(0, 5).every((p) => p.startsWith(home)), 'looks outside the home folder');
  assert.match(report.looksFor[5], /run only if you enable this source/);
  assert.ok(report.looksFor[6].startsWith(path.join(home, '.copilot', 'session-state')), 'Copilot CLI is looked for outside the home folder');
  assert.deepEqual(report.writes, [
    path.join(stateDir(ctx), 'local.json'),
    path.join(stateDir(ctx), 'audit.jsonl'),
    ...['ledger.json', 'audit.jsonl', '.gitignore', 'ledger.lock'].map((f) => path.join(repo, '.retro', f)),
  ]);
  assert.deepEqual(report.warnings, []);
  assert.deepEqual(report.sharing, { corrections: 'off', requests: 'off', errors: 'off' });
  assert.match(report.note, /goes to the model enabled in that tool and counts towards the user's token usage/);
  assert.deepEqual(setup(ctx, at('2026-11-29')).disclosure, report);
});

// GitHub Copilot CLI: one session for this repository and one for another
// project, in a home that also holds Copilot CLI's other files.
const COPILOT_CLI_TEXT = { requests: 'copilot cli first request', corrections: 'no, copilot cli correction', errors: 'copilot cli tool failure' };
function copilotCliHome(repo) {
  const home = emptyHome();
  const sessions = path.join(home, '.copilot', 'session-state');
  const start = (folder) => ({ type: 'session.start', data: { startTime: '2026-11-20T09:00:00.000Z', context: { cwd: folder, gitRoot: folder } }, timestamp: '2026-11-20T09:00:00.000Z' });
  write(path.join(sessions, 'mine', 'events.jsonl'), [
    start(repo),
    { type: 'user.message', data: { content: COPILOT_CLI_TEXT.requests, transformedContent: `<reminder>wrapped</reminder> ${COPILOT_CLI_TEXT.requests}` } },
    { type: 'user.message', data: { content: COPILOT_CLI_TEXT.corrections } },
    { type: 'tool.execution_complete', data: { success: false, result: { content: COPILOT_CLI_TEXT.errors } } },
  ]);
  // A second line of about 10 KB, so a read in pieces of 4 KiB would go past the first line.
  write(path.join(sessions, 'theirs', 'events.jsonl'), [start('/somewhere/else'), { type: 'user.message', data: { content: `words from another project ${'x'.repeat(10000)}` } }]);
  write(path.join(home, '.copilot', 'config.json'), [{ setting: 'private' }]);
  write(path.join(home, '.copilot', 'logs', 'x.log'), ['log words']);
  return { home, sessions, theirs: path.join(sessions, 'theirs', 'events.jsonl') };
}

// Records every path passed to the fs calls that look at or open a file, and
// for each readSync the file it reads and the byte position it reads up to.
function recordPaths(t) {
  const seen = [];
  const opened = new Map();
  for (const name of ['readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'openSync', 'existsSync']) {
    const original = fs[name];
    t.mock.method(fs, name, function (target, ...rest) {
      seen.push({ name, path: String(target) });
      const result = original.call(this, target, ...rest);
      if (name === 'openSync') opened.set(result, String(target));
      return result;
    });
  }
  const readSync = fs.readSync;
  t.mock.method(fs, 'readSync', function (fd, ...rest) {
    const [, , length, position] = rest;
    const end = typeof position === 'number' && typeof length === 'number' ? position + length : Infinity;
    seen.push({ name: 'readSync', path: String(opened.get(fd)), end });
    return readSync.call(this, fd, ...rest);
  });
  return seen;
}

test('the Copilot CLI source touches nothing in ~/.copilot outside session-state/ and reads other sessions only up to the end of their first line', (t) => {
  const repo = history();
  const { home, sessions, theirs } = copilotCliHome(repo);
  const ctx = ctxFor(repo, home);
  const seen = recordPaths(t);
  const printed = JSON.stringify([setup(ctx, at('2026-11-29'), { share: 'all' }), evidence(ctx, ...window), disclosure(ctx)]);
  t.mock.restoreAll();

  const copilot = path.join(home, '.copilot');
  const touched = seen.filter((x) => x.path === copilot || x.path.startsWith(copilot + path.sep));
  assert.ok(touched.length > 0, 'the check is not looking at the right thing');
  for (const x of touched) assert.ok(x.path === sessions || x.path.startsWith(sessions + path.sep), `${x.name} on ${x.path}`);
  assert.deepEqual([...new Set(seen.filter((x) => x.path === theirs).map((x) => x.name))].sort(), ['lstatSync', 'openSync', 'readSync']);
  const lineEnd = fs.readFileSync(theirs).indexOf(10) + 1; // the first line, its newline included
  const reads = seen.filter((x) => x.name === 'readSync' && x.path === theirs);
  assert.ok(reads.length > 0, 'the other session was not read at all');
  for (const x of reads) assert.ok(x.end <= lineEnd, `read up to byte ${x.end} of the other session, past the end of its first line at ${lineEnd}`);
  assert.equal(printed.includes('words from another project'), false);
  assert.ok(printed.includes(COPILOT_CLI_TEXT.requests), 'the matching session was not read');
  assert.equal(printed.includes('wrapped'), false, 'transformedContent was read');
});

test('Copilot CLI session text is printed only for the options that are switched on', () => {
  const phrases = Object.values(COPILOT_CLI_TEXT);
  const repo = history();
  const ctx = ctxFor(repo, copilotCliHome(repo).home);
  const quiet = JSON.stringify([setup(ctx, at('2026-11-29')), evidence(ctx, ...window), disclosure(ctx)]);
  for (const phrase of phrases) assert.equal(quiet.includes(phrase), false, `"${phrase}" was printed with every option off`);
  for (const id of Object.keys(OPTIONS)) {
    const own = history();
    const one = ctxFor(own, copilotCliHome(own).home);
    const printed = JSON.stringify([setup(one, at('2026-11-29'), { share: id }), evidence(one, ...window)]);
    assert.ok(printed.includes(COPILOT_CLI_TEXT[id]), `${id} on, but "${COPILOT_CLI_TEXT[id]}" is missing`);
    for (const other of Object.keys(OPTIONS).filter((x) => x !== id)) assert.equal(printed.includes(COPILOT_CLI_TEXT[other]), false, `${id} on, but "${COPILOT_CLI_TEXT[other]}" (${other}) was printed`);
  }
});

test('a switched-off Copilot CLI source is not looked for', (t) => {
  const repo = history();
  const { home } = copilotCliHome(repo);
  const ctx = ctxFor(repo, home);
  const seen = recordPaths(t);
  const result = setup(ctx, at('2026-11-29'), { disable: 'copilot-cli' });
  t.mock.restoreAll();
  const copilot = path.join(home, '.copilot');
  assert.deepEqual(seen.filter((x) => x.path === copilot || x.path.startsWith(copilot + path.sep)), []);
  assert.equal(result.sources.find((s) => s.id === 'copilot-cli').status, 'off');
});
