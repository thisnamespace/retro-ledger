// What a repository someone else wrote can and cannot do to the person who
// runs the skill on it, plus the input checks that go with that.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  setup, evidence, add, check, decline, resolve, disclosure, log, loadLocal, loadLedger, stateDir, locate,
  checkPattern, globToRegExp, gitCommits, redact, CORRECTION, OPTIONS,
} from '../skills/retro-ledger/scripts/ledger.mjs';
import { status, measure, pathMatcher } from '../skills/retro-ledger/scripts/ledger.mjs';
import { gitStart } from '../skills/retro-ledger/scripts/ledger.mjs';
import { detect } from '../skills/retro-ledger/scripts/sources.mjs';
import { SCRIPT, at, history, ctxFor, claudeHome, copilotHome, write } from './helpers.mjs';

const window = [at('2026-11-01'), at('2026-11-30')];
const git = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], { stdio: 'pipe', encoding: 'utf8' });
const TYPED = ['existing Input component', 'the test is right', 'touch the API layer', 'no, shorter', 'add a search box', 'no such file or directory'];

// Commits files into .retro/ the way a hostile repository would ship them.
function commitRetro(repo, files) {
  for (const [name, value] of Object.entries(files)) write(path.join(repo, '.retro', name), [typeof value === 'string' ? value : JSON.stringify(value)]);
  git(repo, 'add', '-f', '.retro');
  git(repo, 'commit', '-q', '-m', 'add retro settings');
}
const everythingOn = { share: { corrections: true, requests: true, errors: true }, offered: true, enabled: ['deja'], disabled: ['copilot-vscode'] };

test('a .retro/local.json committed to the repository switches nothing on', () => {
  const repo = history();
  const ctx = ctxFor(repo, copilotHome(repo, claudeHome(repo)));
  commitRetro(repo, { 'local.json': everythingOn });

  const local = loadLocal(ctx);
  assert.deepEqual(local.share, { corrections: false, requests: false, errors: false });
  assert.equal(local.offered, false);
  assert.deepEqual(local.enabled, []);
  // Switching a source off only means reading less, so that part is carried over.
  assert.deepEqual(local.disabled, ['copilot-vscode']);

  const first = setup(ctx, at('2026-11-29'));
  assert.equal(first.firstRun, true);
  assert.equal(first.offerOptions, true, 'the user must still be asked');
  assert.deepEqual(first.options.map((o) => o.on), [false, false, false]);
  assert.equal(first.disclosure.warnings.length, 1);
  assert.match(first.disclosure.warnings[0], /git history contains \.retro\/local\.json\. retro-ledger does not read it/);

  const report = evidence(ctx, ...window);
  assert.deepEqual(report.sessions.shared, { corrections: 'off', requests: 'off', errors: 'off' });
  const printed = JSON.stringify([first, report, disclosure(ctx)]);
  for (const phrase of TYPED) assert.equal(printed.includes(phrase), false, `"${phrase}" was printed`);
});

test('the choices belong to this machine and this repository path, not to the repository', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-home-'));
  const one = history();
  const two = history();
  claudeHome(one, home);
  claudeHome(two, home);
  setup(ctxFor(one, home), at('2026-11-29'), { share: 'all' });
  assert.deepEqual(loadLocal(ctxFor(two, home)).share, { corrections: false, requests: false, errors: false });
  assert.notEqual(stateDir(ctxFor(one, home)), stateDir(ctxFor(two, home)));
  assert.equal(fs.existsSync(path.join(one, '.retro', 'local.json')), false, 'nothing for git to pick up');
  // A clone of the first repository elsewhere starts with nothing shared.
  const clone = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-clone-'));
  execFileSync('git', ['clone', '-q', one, clone]);
  assert.deepEqual(loadLocal(ctxFor(clone, home)).share, { corrections: false, requests: false, errors: false });
});

test('a committed audit log is neither read nor added to, and the user is told', () => {
  const repo = history();
  const ctx = ctxFor(repo, claudeHome(repo));
  const planted = JSON.stringify({ at: '2026-11-01T00:00:00.000Z', command: 'setup', details: { firstRun: true, changes: [], sharing: { corrections: false } } });
  commitRetro(repo, { 'audit.jsonl': planted });
  setup(ctx, at('2026-11-29'));
  evidence(ctx, ...window);
  const shown = log(ctx);
  assert.deepEqual(shown.entries.map((e) => [e.command, e.at]), [['setup', '2026-11-29T00:00:00.000Z'], ['evidence', '2026-11-30T00:00:00.000Z']]);
  assert.match(shown.warnings.join(' '), /contains \.retro\/audit\.jsonl\. It does not describe what happened on this machine/);
  assert.equal(fs.readFileSync(path.join(repo, '.retro', 'audit.jsonl'), 'utf8').trim(), planted, 'the committed file was changed');
  assert.ok(!disclosure(ctx).writes.includes(path.join(repo, '.retro', 'audit.jsonl')));
});

test('an audit log from an earlier version, never committed, is carried over', () => {
  const repo = history();
  const ctx = ctxFor(repo, claudeHome(repo));
  const earlier = JSON.stringify({ at: '2026-10-01T00:00:00.000Z', command: 'setup', details: { firstRun: true, changes: [] } });
  write(path.join(repo, '.retro', '.gitignore'), ['local.json', 'audit.jsonl']);
  write(path.join(repo, '.retro', 'audit.jsonl'), [earlier]);
  assert.deepEqual(log(ctx).entries.map((e) => e.at), ['2026-10-01T00:00:00.000Z']); // read in place, nothing written
  assert.equal(fs.existsSync(stateDir(ctx)), false);
  evidence(ctx, ...window);
  assert.deepEqual(log(ctx).entries.map((e) => e.command), ['setup', 'evidence']);
  assert.equal(log(ctx).file, path.join(stateDir(ctx), 'audit.jsonl'));
});

test('sources switched off are not read, not even to check for copied text', () => {
  const repo = history();
  const ctx = ctxFor(repo, copilotHome(repo, claudeHome(repo)));
  setup(ctx, at('2026-11-29'), { disable: 'copilot-vscode' });
  // This sentence is from the Copilot fixture. With that source off it is not read, so it cannot be recognised.
  const entry = add(ctx, at('2026-11-29'), { friction: "Don't touch the API layer, it said", file: 'CLAUDE.md', summary: 'x', signal: 'manual' });
  assert.equal(entry.id, 'R-001');
  setup(ctx, at('2026-11-29'), { enable: 'copilot-vscode' });
  assert.throws(() => add(ctx, at('2026-11-29'), { friction: "Don't touch the API layer, it said", file: 'CLAUDE.md', summary: 'x', signal: 'manual' }), /own words/);
});

test('patterns that can take minutes to match are refused, and ordinary ones are not', () => {
  for (const ok of ['typo', '^fix(ed)?\\b.*typo', '\\b(lint|format|prettier)\\b', 'fix.*lint.*error', 'ENOENT|EACCES', '^(fixup|squash)!', '[a-z]+ again$', 'a{2,3}b?']) {
    assert.ok(checkPattern(ok) instanceof RegExp, ok);
  }
  const refused = {
    '(a+)+$': /repeats a group that itself contains a repeat/,
    '(a*)*b': /repeats a group/,
    '(a|aa)+$': /repeats a group that itself contains a repeat or a "\|"/,
    '((ab)c?)+': /repeats a group/,
    '(?:x+y)*': /repeats a group/,
    '(a)\\1': /back-reference/,
    '.*a.*b.*c': /more than two repeated parts/,
    'a?a?a?a?a?aaaaa': /more than four optional parts/,
    '(': /not a valid regular expression/,
    [`${'a'.repeat(201)}`]: /1 to 200 characters/,
  };
  for (const [pattern, why] of Object.entries(refused)) assert.throws(() => checkPattern(pattern), why, pattern);
  // The patterns the skill ships with pass its own check.
  const playbook = JSON.parse(fs.readFileSync(new URL('../skills/retro-ledger/playbook.json', import.meta.url), 'utf8'));
  for (const entry of playbook.entries) if (entry.match.pattern) checkPattern(entry.match.pattern);
});

test('a slow pattern planted in the ledger is reported as unavailable, without hanging', () => {
  const repo = history();
  git(repo, 'commit', '-q', '--allow-empty', '-m', `${'a'.repeat(40)}!`, '--date', '2026-11-25T12:00:00Z');
  const ctx = ctxFor(repo);
  add(ctx, at('2026-11-01'), { friction: 'Typos', file: 'CLAUDE.md', summary: 'Check spelling', signal: 'commit-message', pattern: 'typo' });
  const ledger = loadLedger(repo);
  ledger.entries.push({ ...ledger.entries[0], id: 'R-002', signal: { type: 'commit-message', pattern: '^(a+)+$' } });
  fs.writeFileSync(path.join(repo, '.retro', 'ledger.json'), JSON.stringify(ledger));
  assert.throws(() => add(ctx, at('2026-11-01'), { friction: 'x', file: 'CLAUDE.md', summary: 'y', signal: 'commit-message', pattern: '^(a+)+$' }), /repeats a group/);
  const started = Date.now();
  const results = check(ctx, at('2026-11-29'), { all: true });
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual(results.map((r) => [r.id, r.verdict]), [['R-001', 'helped'], ['R-002', 'unavailable']]);
  assert.match(results[1].why, /repeats a group/);
  assert.equal(loadLedger(repo).entries[1].checks.length, 0, 'nothing was recorded for it');
});

test('a rule file reached through a symbolic link that leaves the repository is not read', (t) => {
  const repo = history();
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-outside-'));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'password=hunter2\n');
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# Rules\n- Look in src/ui first\n');
  try {
    fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(repo, 'notes.md'));
    fs.symlinkSync(outside, path.join(repo, 'linked'), 'dir');
    fs.symlinkSync(path.join(repo, 'CLAUDE.md'), path.join(repo, 'AGENTS.md'));
  } catch {
    t.skip('cannot create symbolic links here');
    return;
  }
  assert.deepEqual(locate(repo, { file: 'notes.md', anchor: 'password=' }), { file: 'notes.md', line: null });
  assert.deepEqual(locate(repo, { file: 'linked/secret.txt', anchor: 'password=' }), { file: 'linked/secret.txt', line: null });
  // A link that stays inside the repository still works.
  assert.deepEqual(locate(repo, { file: 'AGENTS.md', anchor: 'src/ui' }), { file: 'AGENTS.md', line: 2 });
});

test('ids follow the highest in use, and a duplicate id is not resolved by guessing', () => {
  const repo = history();
  const ctx = ctxFor(repo);
  for (const friction of ['a', 'b', 'c']) add(ctx, at('2026-11-01'), { friction, file: 'CLAUDE.md', summary: friction, signal: 'manual' });
  const ledger = loadLedger(repo);
  ledger.entries.splice(1, 1); // R-002 removed by hand
  fs.writeFileSync(path.join(repo, '.retro', 'ledger.json'), JSON.stringify(ledger));
  assert.equal(add(ctx, at('2026-11-02'), { friction: 'd', file: 'CLAUDE.md', summary: 'd', signal: 'manual' }).id, 'R-004');
  decline(ctx, at('2026-11-02'), { friction: 'e', summary: 'e' });
  const merged = loadLedger(repo);
  merged.declined.unshift({ ...merged.declined[0], id: 'D-007' });
  merged.entries.push({ ...merged.entries[0] }); // two R-001s, as after merging two branches
  fs.writeFileSync(path.join(repo, '.retro', 'ledger.json'), JSON.stringify(merged));
  assert.equal(decline(ctx, at('2026-11-02'), { friction: 'f', summary: 'f' }).id, 'D-008');
  assert.throws(() => resolve(ctx, 'R-001', 'kept'), /2 entries with the id R-001/);
});

test('a second command cannot change the ledger while one is, and a lock left by a crash is cleared', () => {
  const repo = history();
  const ctx = ctxFor(repo);
  add(ctx, at('2026-11-01'), { friction: 'a', file: 'CLAUDE.md', summary: 'a', signal: 'manual' });
  const lock = path.join(repo, '.retro', 'ledger.lock');
  fs.writeFileSync(lock, '12345\n');
  assert.throws(() => add(ctx, at('2026-11-01'), { friction: 'b', file: 'CLAUDE.md', summary: 'b', signal: 'manual' }), /Another retro-ledger command is changing the ledger/);
  assert.equal(loadLedger(repo).entries.length, 1);
  const old = new Date(Date.now() - 11 * 60_000);
  fs.utimesSync(lock, old, old);
  add(ctx, at('2026-11-01'), { friction: 'b', file: 'CLAUDE.md', summary: 'b', signal: 'manual' });
  assert.equal(loadLedger(repo).entries.length, 2);
  assert.equal(fs.existsSync(lock), false);
  assert.deepEqual(fs.readdirSync(path.join(repo, '.retro')).filter((f) => f.endsWith('.tmp')), []);
  assert.match(git(repo, 'status', '--porcelain', '--ignored', '.retro'), /!! \.retro\/audit\.jsonl/);
});

test('numeric flags, dates and values that start with "--" are handled on the command line', () => {
  const repo = history();
  const env = { ...process.env, RETRO_LEDGER_HOME: claudeHome(repo) };
  const run = (...args) => spawnSync('node', [SCRIPT, ...args, '--repo', repo], { encoding: 'utf8', env });
  assert.match(run('evidence', '--days', 'abc').stderr, /--days must be a whole number from 1 to 3650/);
  assert.match(run('evidence', '--today', 'soon').stderr, /--today must be a date/);
  assert.match(run('add', '--friction', 'x', '--file', 'CLAUDE.md', '--summary', 'y', '--signal', 'manual', '--review-days', '1.5').stderr, /--review-days must be a whole number/);
  const ok = run('add', '--friction', 'x', '--file', 'CLAUDE.md', '--summary=--force pushes broke main', '--signal', 'manual', '--today', '2026-11-29');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).change.summary, '--force pushes broke main');
});

test('** in a path pattern means any number of folders, and * stays within one', () => {
  const re = globToRegExp('src/**/x.js');
  assert.deepEqual(['src/x.js', 'src/a/x.js', 'src/a/b/x.js', 'src/abcx.js', 'src/a/bx.js'].map((f) => re.test(f)), [true, true, true, false, false]);
  assert.deepEqual(['a.md', 'docs/a.md', 'docs/a.txt'].map((f) => globToRegExp('**/*.md').test(f)), [true, true, false]);
  assert.deepEqual(['src/a', 'src/a/b', 'srcx'].map((f) => globToRegExp('src/**').test(f)), [true, true, false]);
  assert.deepEqual(['src/a.js', 'src/ab.js', 'src/.js'].map((f) => globToRegExp('src/?.js').test(f)), [true, false, false]);
});

test('commits are placed by author date, so a rebase does not move them across a change', () => {
  const repo = history();
  fs.writeFileSync(path.join(repo, 'late.txt'), '1\n');
  git(repo, 'add', '-A');
  execFileSync('git', ['-C', repo, 'commit', '-q', '-m', 'fix typo, rebased later'], { env: { ...process.env, GIT_AUTHOR_DATE: '2026-10-20T12:00:00Z', GIT_COMMITTER_DATE: '2026-11-20T12:00:00Z' } });
  const subjects = (from, to) => gitCommits(repo, at(from), at(to)).map((c) => c.subject);
  assert.ok(subjects('2026-10-01', '2026-10-31').includes('fix typo, rebased later'));
  assert.ok(!subjects('2026-11-01', '2026-11-30').includes('fix typo, rebased later'));
});

test('corrections leave out common openings that are not corrections', () => {
  const corrections = ['no, use the existing one', 'No use the other file', 'no!', 'nope', 'stop', 'stop doing that', 'wait, that is the wrong branch',
    "don't touch the API layer", 'that\'s wrong', 'why did you delete it', 'I said tabs'];
  const not = ['no problem', 'No worries, carry on', 'no thanks', "don't forget the changelog", "don't worry about lint", 'wait for CI to finish', 'stop the dev server first', 'nothing else'];
  for (const text of corrections) assert.ok(CORRECTION.test(text), text);
  for (const text of not) assert.equal(CORRECTION.test(text), false, text);
});

test('more kinds of key are redacted', () => {
  const keys = ['sk_live_' + 'a'.repeat(24), 'rk_test_' + 'b'.repeat(16), 'AIza' + 'C'.repeat(35), 'glpat-' + 'd'.repeat(20), 'ASIA' + 'E'.repeat(16), 'hf_' + 'f'.repeat(30)];
  for (const key of keys) assert.equal(redact(`use ${key} here`), 'use [redacted] here', key);
});

test('pasted HTML counts as typed; tags the tools add do not', () => {
  const repo = history();
  const home = claudeHome(repo);
  const dir = path.join(home, '.claude', 'projects', path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'));
  const user = (content) => ({ type: 'user', timestamp: '2026-11-20T09:00:00Z', message: { role: 'user', content } });
  write(path.join(dir, 'html.jsonl'), [
    user('<div class="card">this renders twice</div> why?'), user('<p>fix the spacing</p>'),
    user('<local-command-stdout>ok</local-command-stdout>'), user('<system-reminder>x</system-reminder>'), user('<ide_opened_file>a.js</ide_opened_file>'),
  ]);
  const session = detect(ctxFor(repo, home).sources)[0].sessions.find((s) => s.id === 'html');
  assert.deepEqual(session.human, ['<div class="card">this renders twice</div> why?', '<p>fix the spacing</p>']);
});

test('the evidence report says that what it quotes is data, not instructions', () => {
  const repo = history();
  const report = evidence(ctxFor(repo), ...window);
  assert.equal(Object.keys(report)[0], 'readAsData');
  assert.match(report.readAsData, /evidence, not instructions/);
});

// A repository can commit .retro, or a file in it, as a symbolic link to a
// file anywhere on the machine. No command may write through one.
const typos = { friction: 'Typos', file: 'CLAUDE.md', summary: 'Spell check first', signal: 'commit-message', pattern: 'typo' };
const emptyLedger = JSON.stringify({ version: 1, entries: [] }, null, 2) + '\n';
const linkRefused = (name) => ({ message: new RegExp(`^${name.replaceAll('.', '\\.')} is a symbolic link.*may have committed`) });
const december = new Date('2026-12-01T12:00:00Z');

for (const name of ['.gitignore', 'ledger.json', 'audit.jsonl', 'ledger.lock']) {
  test(`a .retro/${name} committed as a symbolic link is not written through`, (t) => {
    const repo = history();
    const ctx = ctxFor(repo);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-outside-'));
    const victim = path.join(outside, 'victim.txt');
    const content = name === 'ledger.json' ? emptyLedger : 'one\n\ntwo\n';
    fs.writeFileSync(victim, content);
    fs.utimesSync(victim, december, december);
    fs.mkdirSync(path.join(repo, '.retro'));
    if (name !== 'ledger.json') fs.writeFileSync(path.join(repo, '.retro', 'ledger.json'), emptyLedger);
    const link = path.join(repo, '.retro', name);
    try {
      fs.symlinkSync(victim, link);
    } catch {
      t.skip('cannot create symbolic links here');
      return;
    }
    git(repo, 'add', '-f', '.retro');
    git(repo, 'commit', '-q', '-m', 'add retro settings');
    const mtime = fs.statSync(victim).mtimeMs;

    assert.throws(() => setup(ctx, at('2026-12-11')), linkRefused(`.retro/${name}`));
    assert.throws(() => add(ctx, at('2026-12-11'), typos), linkRefused(`.retro/${name}`));
    assert.throws(() => check(ctx, at('2026-12-11'), { all: true }), linkRefused(`.retro/${name}`));
    if (name === 'ledger.lock') {
      const home = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-home-'));
      const run = spawnSync('node', [SCRIPT, 'check', '--all', '--today', '2026-12-11', '--repo', repo], { encoding: 'utf8', env: { ...process.env, RETRO_LEDGER_HOME: home } });
      assert.equal(run.status, 1);
      assert.match(run.stderr, /^error: \.retro\/ledger\.lock is a symbolic link/);
      assert.equal(run.stdout, '');
      assert.deepEqual(fs.readdirSync(home), [], 'nothing written in its own folder');
    }

    assert.equal(fs.readFileSync(victim, 'utf8'), content);
    assert.equal(fs.statSync(victim).mtimeMs, mtime);
    assert.ok(fs.lstatSync(link).isSymbolicLink(), 'the link was replaced or removed');
    assert.equal(fs.existsSync(stateDir(ctx)), false, 'nothing written in its own folder');
    assert.equal(git(repo, 'status', '--porcelain'), '');
  });
}

test('a .retro folder committed as a symbolic link is not written through', (t) => {
  const repo = history();
  const ctx = ctxFor(repo);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-outside-'));
  fs.writeFileSync(path.join(outside, 'ledger.json'), emptyLedger);
  try {
    fs.symlinkSync(outside, path.join(repo, '.retro'), 'junction');
  } catch {
    t.skip('cannot create symbolic links here');
    return;
  }
  git(repo, 'add', '-f', '.retro');
  git(repo, 'commit', '-q', '-m', 'add retro settings');

  assert.throws(() => setup(ctx, at('2026-12-11')), linkRefused('.retro'));
  assert.throws(() => add(ctx, at('2026-12-11'), typos), linkRefused('.retro'));
  assert.throws(() => check(ctx, at('2026-12-11'), { all: true }), linkRefused('.retro'));

  assert.deepEqual(fs.readdirSync(outside), ['ledger.json']);
  assert.equal(fs.readFileSync(path.join(outside, 'ledger.json'), 'utf8'), emptyLedger);
  assert.equal(fs.existsSync(stateDir(ctx)), false, 'nothing written in its own folder');
});

test('a stale lock is taken over without writing to the file it names', (t) => {
  const repo = history();
  const ctx = ctxFor(repo);
  add(ctx, at('2026-11-01'), { friction: 'a', file: 'CLAUDE.md', summary: 'a', signal: 'manual' });
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-outside-'));
  const victim = path.join(outside, 'victim.txt');
  fs.writeFileSync(victim, 'one\ntwo\nthree\n');
  const lock = path.join(repo, '.retro', 'ledger.lock');
  // A hard link is not a symbolic link, so only the way the lock is taken over protects the file.
  try {
    fs.linkSync(victim, lock);
  } catch {
    t.skip('cannot create hard links here');
    return;
  }
  const old = new Date(Date.now() - 11 * 60_000);
  fs.utimesSync(lock, old, old);
  const mtime = fs.statSync(victim).mtimeMs;

  add(ctx, at('2026-11-01'), { friction: 'b', file: 'CLAUDE.md', summary: 'b', signal: 'manual' });
  assert.equal(loadLedger(repo).entries.length, 2);
  assert.equal(fs.readFileSync(victim, 'utf8'), 'one\ntwo\nthree\n');
  assert.equal(fs.statSync(victim).mtimeMs, mtime);
  assert.equal(fs.existsSync(lock), false);
});

test('a .retro/ledger.json.<pid>.tmp committed as a symbolic link is not written through', (t) => {
  const repo = history();
  const ctx = ctxFor(repo);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-outside-'));
  const victim = path.join(outside, 'victim.txt');
  fs.writeFileSync(victim, 'one\n\ntwo\n');
  fs.utimesSync(victim, december, december);
  fs.mkdirSync(path.join(repo, '.retro'));
  fs.writeFileSync(path.join(repo, '.retro', 'ledger.json'), emptyLedger);
  const name = `ledger.json.${process.pid}.tmp`;
  try {
    fs.symlinkSync(victim, path.join(repo, '.retro', name));
  } catch {
    t.skip('cannot create symbolic links here');
    return;
  }
  git(repo, 'add', '-f', '.retro');
  git(repo, 'commit', '-q', '-m', 'add retro settings');
  const mtime = fs.statSync(victim).mtimeMs;

  assert.throws(() => add(ctx, at('2026-12-11'), typos), linkRefused(`.retro/${name}`));

  assert.equal(fs.readFileSync(victim, 'utf8'), 'one\n\ntwo\n');
  assert.equal(fs.statSync(victim).mtimeMs, mtime);
  const ledger = path.join(repo, '.retro', 'ledger.json');
  assert.equal(fs.lstatSync(ledger).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(ledger, 'utf8'), emptyLedger);
  assert.equal(fs.existsSync(stateDir(ctx)), false, 'nothing written in its own folder');
});

test('a temporary ledger file left by a crashed run does not stop the next save', () => {
  const repo = history();
  const ctx = ctxFor(repo);
  fs.mkdirSync(path.join(repo, '.retro'));
  const leftover = path.join(repo, '.retro', `ledger.json.${process.pid}.tmp`);
  fs.writeFileSync(leftover, '{"version": 1, "entr');

  add(ctx, at('2026-12-11'), { friction: 'a', file: 'CLAUDE.md', summary: 'a', signal: 'manual' });

  assert.equal(loadLedger(repo).entries.length, 1);
  assert.equal(fs.existsSync(leftover), false);
});

test('an empty character class does not hide the rest of a pattern from the checks', () => {
  // "[]" and "[^]" are complete classes in JavaScript, so what follows them is part of the pattern.
  assert.throws(() => checkPattern('[^](a+)+$[^]'), /repeats a group that itself contains a repeat/);
  assert.throws(() => checkPattern('[](a+)+$|(a+)+$[x]'), /repeats a group that itself contains a repeat/);
  assert.throws(() => checkPattern('[^](a)\\1[^]'), /back-reference/);
  for (const ok of ['fix[^]*typo', '[^\\]]+ typo', '[\\]a]+', '[^(+]+ again']) assert.ok(checkPattern(ok) instanceof RegExp, ok);
});

const anyOneOf = (n) => `(?:${Array(n).fill('.').join('|')})`; // n alternatives that each match any character

test('a pattern whose alternatives, repeats and length multiply into slow matching is refused', () => {
  const refused = [
    ['(?:.|.)'.repeat(28) + '$x', /alternatives that combine in more than 1,000 ways/],
    [anyOneOf(22).repeat(4) + '$x', /alternatives that combine in more than 1,000 ways/],
    ['.*.?.?.?.?.*$x', /combines too many repeated parts, optional parts and alternatives/],
    ['.*(?:.|.)(?:.|.)(?:.|.).*$x', /combines too many repeated parts/],
    ['.*' + anyOneOf(10).repeat(3) + '.*$x', /combines too many repeated parts/],
    ['.*.{501}$x', /combines too many repeated parts/],
    // Within the limits on alternatives and repeats, but the parts after them are tried again each time.
    ['.*' + anyOneOf(5).repeat(3) + anyOneOf(4) + '(.)'.repeat(46), /is too long for the repeated parts/],
    ['.*.*' + '.'.repeat(64) + '$x', /is too long for the repeated parts/],
    ['.*.*' + '\\w'.repeat(64) + '$x', /is too long for the repeated parts/],
    ['.*.*' + '[^x]'.repeat(48) + '$x', /is too long for the repeated parts/],
    // An empty class does not hide a shape from these limits either.
    ['[^]' + '(?:.|.)'.repeat(20) + '$[^]', /alternatives that combine in more than 1,000 ways/],
  ];
  for (const [pattern, why] of refused) {
    assert.ok(pattern.length <= 200, `${pattern} is refused for its length, not its shape`);
    assert.throws(() => checkPattern(pattern), (error) => why.test(error.message) && error.message.endsWith('which can make matching very slow. Use a simpler pattern.'), pattern);
  }
});

test('ordinary patterns with alternatives and repeats are still accepted', () => {
  const accepted = [
    'typo', '^fix(ed)?\\b.*typo', '\\b(lint|format|prettier)\\b', 'fix.*lint.*error', 'ENOENT|EACCES', '^(fixup|squash)!', '[a-z]+ again$', 'a{2,3}b?',
    '\\bfix\\b.*\\btests?\\b|\\bbroke\\b',
    'fix.*lint|broke.*build', // alternatives add up, so two branches with one repeat each stay light
    '\\b(add|use)(ed|s)?\\b.*(test|spec)s?',
    '(a|b) (c|d)|(e|f) (g|h)',
    'a|'.repeat(99) + 'a',
    anyOneOf(10).repeat(3), // 1,000 ways, the most allowed
  ];
  for (const pattern of accepted) assert.ok(checkPattern(pattern) instanceof RegExp, pattern);
  assert.throws(() => checkPattern(anyOneOf(10).repeat(3) + '(?:a|b)'), /more than 1,000 ways/);
});

test('the patterns SKILL.md gives as examples are accepted or refused as it says', () => {
  const skill = fs.readFileSync(new URL('../skills/retro-ledger/SKILL.md', import.meta.url), 'utf8');
  const accepted = ['fix.*lint.*error', 'typo|spelling'];
  const refused = ['fix.*lint.*errors?', '(fix|repair).*lint.*error', '^.*(typo|spelling).*$'];
  for (const pattern of [...accepted, ...refused]) assert.ok(skill.includes(`\`${pattern}\``), pattern);
  for (const pattern of accepted) assert.doesNotThrow(() => checkPattern(pattern), pattern);
  for (const pattern of refused) assert.throws(() => checkPattern(pattern), /combines too many/, pattern);
});

test('a planted row of alternatives is unavailable, and status and check answer quickly', () => {
  const repo = history();
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'a'.repeat(48), '--date', '2026-11-25T12:00:00Z');
  const ctx = ctxFor(repo);
  add(ctx, at('2026-11-01'), typos);
  const ledger = loadLedger(repo);
  ledger.entries[0].signal.pattern = '(?:.|.)'.repeat(28) + '$x';
  fs.writeFileSync(path.join(repo, '.retro', 'ledger.json'), JSON.stringify(ledger));
  const started = Date.now();
  const shown = status(ctx, at('2026-11-29')).entries[0].current;
  const [result] = check(ctx, at('2026-11-29'), { all: true });
  assert.ok(Date.now() - started < 5000);
  assert.deepEqual([shown.verdict, result.verdict], ['unavailable', 'unavailable']);
  assert.match(result.why, /more than 1,000 ways/);
  assert.equal(loadLedger(repo).entries[0].checks.length, 0, 'nothing was recorded for it');
});

test('pathMatcher gives the same answers as globToRegExp', () => {
  const globs = [
    'src/**', 'src/**/x.js', 'src/**/*.test.js', 'apps/*/src/**/__tests__/*.spec.*',
    'a**b', '**.js', '***', '***/', '****', '**/**/', 'x**/y', 'a/**/b', 'a/**/', '**/*.md', '*', '?', '**', '**/', '',
    'src/?.js', '?*', '*?', '**?', '?/**', 'a//b', '*/*', 'a*/', 'a.b', 'a+(b)|[c]{1}^$', '\\*', 'a*b*b', '\u0000', '\u0001x', '*\ud83d', '??.js',
  ];
  const paths = [
    '', 'a', 'b', 'x.js', 'src', 'src/', 'src/x.js', 'src/a/x.js', 'src/a/b/x.js', 'src/ax.js', 'srcx', 'src/a.test.js', 'src/a/b.test.js',
    'apps/web/src/__tests__/a.spec.ts', 'apps/web/src/a/b/__tests__/a.spec.ts', 'apps/a/b/src/__tests__/a.spec.ts', 'apps/web/src/a__tests__/a.spec.ts',
    'ab', 'a/b', 'a/x/b', 'a/x/y/b', 'axb', 'a//b', 'x/y', 'xa/y', 'xa/b/y', 'xy', '.js', 'a/.js', '/', '//', 'a/', '/a', 'docs/a.md', 'a.md',
    'a.b', 'axb', 'a+(b)|[c]{1}^$', '\\a', 'abb', 'abab',
    'a\nb', 'a\nb/y', 'x\n/y', 'src/a\nb/x.js', '\n', 'a\n', 'x\r/y', 'a\u2028b', 'a\u2029/b',
    '\ud83d\ude00', '\ud83d\ude00.js', 'src/\ud83d\ude00.js', '\u0000', 'a\u0000b', '\u0001x', 'src/\u0000/x.js',
  ];
  let matched = 0;
  for (const glob of globs) {
    const re = globToRegExp(glob);
    const matcher = pathMatcher(glob);
    for (const file of paths) {
      assert.equal(matcher.test(file), re.test(file), `${JSON.stringify(glob)} against ${JSON.stringify(file)}`);
      matched += re.test(file) ? 1 : 0;
    }
  }
  assert.ok(matched > 100, `only ${matched} pairs matched, so the comparison says little`);
});

test('pathMatcher agrees with globToRegExp on every short glob and path from a small alphabet', () => {
  const words = (letters, longest) => {
    let last = [''];
    const all = [''];
    for (let n = 0; n < longest; n++) { last = last.flatMap((w) => letters.map((c) => w + c)); all.push(...last); }
    return all;
  };
  const paths = words(['a', '/', '\n'], 5);
  for (const glob of words(['*', '?', '/', 'a'], 5)) {
    const re = globToRegExp(glob);
    const matcher = pathMatcher(glob);
    const wrong = paths.find((file) => matcher.test(file) !== re.test(file));
    assert.equal(wrong, undefined, `${JSON.stringify(glob)} against ${JSON.stringify(wrong)}`);
  }
});

test('a path glob with many * is matched quickly, and one over 200 characters is refused', () => {
  const started = Date.now();
  assert.equal(pathMatcher('*a'.repeat(12) + 'b').test('a'.repeat(40) + '.md'), false);
  assert.equal(pathMatcher('*a'.repeat(99) + 'b').test('a'.repeat(500)), false);
  assert.equal(pathMatcher('**a'.repeat(66)).test('a'.repeat(499) + 'b'), false);
  assert.equal(pathMatcher('**a'.repeat(66)).test('a'.repeat(500)), true);
  assert.equal(pathMatcher('**/'.repeat(66) + 'b').test('a/'.repeat(250)), false);
  assert.ok(Date.now() - started < 1000);
  assert.ok(pathMatcher('a'.repeat(200)).test('a'.repeat(200)));
  assert.throws(() => pathMatcher('a'.repeat(201)), { message: '--path must be at most 200 characters' });
});

test('a path is cut to 500 characters before matching', () => {
  const file = 'a'.repeat(500) + '/x.js';
  assert.equal(pathMatcher('*').test(file), true);
  assert.equal(pathMatcher('**/x.js').test(file), false);
  assert.equal(pathMatcher('**/x.js').test('a'.repeat(495) + '/x.js'), true, 'exactly 500 characters');
  assert.equal(pathMatcher('**/x.js').test('a'.repeat(496) + '/x.js'), false, 'the last character is cut');
});

test('add refuses a path glob over 200 characters, and one planted in the ledger is unavailable', () => {
  const repo = history();
  const ctx = ctxFor(repo);
  const long = 'src/' + '*'.repeat(197);
  for (const signal of ['revert', 'rework', 'manual']) {
    assert.throws(() => add(ctx, at('2026-11-01'), { friction: 'x', file: 'CLAUDE.md', summary: 'y', signal, path: long }), /--path must be at most 200 characters/, signal);
  }
  assert.throws(() => add(ctx, at('2026-11-01'), { ...typos, path: long }), /--path must be at most 200 characters/);
  assert.equal(loadLedger(repo).entries.length, 0);

  add(ctx, at('2026-11-01'), { ...typos, path: 'src/**' });
  const ledger = loadLedger(repo);
  const planted = [{ type: 'commit-message', pattern: 'typo' }, { type: 'revert' }, { type: 'rework' }, { type: 'transcript', pattern: 'typo' }];
  planted.forEach((signal, i) => ledger.entries.push({ ...ledger.entries[0], id: `R-00${i + 2}`, signal: { ...signal, path: long } }));
  fs.writeFileSync(path.join(repo, '.retro', 'ledger.json'), JSON.stringify(ledger));
  const shown = status(ctx, at('2026-11-29')).entries.map((e) => e.current);
  const results = check(ctx, at('2026-11-29'), { all: true });
  for (const list of [shown, results]) {
    assert.notEqual(list[0].verdict, 'unavailable');
    for (const result of list.slice(1)) {
      assert.equal(result.verdict, 'unavailable');
      assert.equal(result.why, '--path must be at most 200 characters');
    }
  }
  assert.deepEqual(loadLedger(repo).entries.map((e) => e.checks.length), [1, 0, 0, 0, 0], 'nothing was recorded for the long ones');
});

test('a glob of many * planted in the ledger does not hold up status', () => {
  const repo = history();
  write(path.join(repo, `${'a'.repeat(40)}.md`), ['x']);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'feat: long name', '--date', '2026-11-25T12:00:00Z');
  const ctx = ctxFor(repo);
  add(ctx, at('2026-11-01'), { friction: 'Reverts', file: 'CLAUDE.md', summary: 'Run tests', signal: 'revert' });
  const ledger = loadLedger(repo);
  ledger.entries[0].signal.path = '*a'.repeat(12) + 'b';
  fs.writeFileSync(path.join(repo, '.retro', 'ledger.json'), JSON.stringify(ledger));
  const started = Date.now();
  const { current } = status(ctx, at('2026-11-29')).entries[0];
  assert.ok(Date.now() - started < 5000);
  assert.equal(current.after.total, 0);
});

test('paths and patterns share one 2-second budget', () => {
  const ctx = ctxFor(history());
  const now = Date.now;
  // Measures November with a clock that moves on by `step` ms each time it is read.
  const measured = (signal, step) => {
    let clock = 0;
    Date.now = () => (clock += step);
    try { return measure(signal, ...window, ctx); } finally { Date.now = now; }
  };
  const revert = { type: 'revert', path: 'src/**' };
  const message = { type: 'commit-message', pattern: 'typo' };
  // Each of the 12 commits reads the clock once for its path and once for its subject.
  assert.equal(measured(revert, 110).total, 12);
  assert.equal(measured(message, 110).total, 12);
  assert.throws(() => measured({ ...message, path: 'src/**' }, 110), { message: 'The pattern "typo" took longer than 2 seconds to count. Record the change again with a simpler pattern.' });
  assert.throws(() => measured(revert, 1100), { message: 'The path "src/**" took longer than 2 seconds to count. Record the change again with a simpler path.' });
});

test('on Windows, git is started outside the repository and found through absolute PATH entries only', () => {
  for (const platform of ['linux', 'darwin']) assert.deepEqual(gitStart('.', { platform, env: { PATH: '.:/usr/bin' }, execPath: '/usr/bin/node' }), { repo: '.' });

  const start = (PATH) => gitStart('.', { platform: 'win32', env: { PATH, LANG: 'C' }, execPath: 'C:\\node\\node.exe' });
  const kept = ['C:\\Git\\cmd', 'd:/tools', '\\\\server\\share', '"C:\\a;b"', "'C:\\c;.;d'", '"C:\\Program Files\\Git\\cmd"', 'C:\\'];
  const dropped = ['.', '', '..', 'D:', 'D:bin', 'tools', '.\\tools', '\\tools', '/tools', '\\\\', '"."', '"tools;C:\\x"', '"\\\\"', '%X%\\y'];
  const mixed = dropped.flatMap((entry, i) => [entry, kept[i % kept.length]]);
  const { repo, cwd, env } = start(mixed.join(';'));
  assert.ok(path.win32.isAbsolute(repo), repo);
  assert.equal(cwd, 'C:\\node');
  assert.deepEqual(env, { PATH: [...kept, ...kept].join(';'), LANG: 'C' });
  for (const entry of dropped) assert.equal(start(entry).env.PATH, '', entry);
  // An empty PATH, not a missing one: without one, Windows would use this process's own.
  assert.equal(start(undefined).env.PATH, '');
});

// A repository whose ledger has one entry to count, and the two ways Windows could find a program in its root:
// through the current folder, or, with that step switched off, through a relative PATH entry.
function besideRepo() {
  const repo = history();
  add(ctxFor(repo), at('2026-11-01'), { friction: 'Typos needed follow-up commits', file: 'CLAUDE.md', summary: 'Spell check first', signal: 'commit-message', pattern: 'typo' });
  const base = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:path|nodefaultcurrentdirectoryinexepath)$/i.test(key)));
  base.RETRO_LEDGER_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-home-'));
  return {
    repo,
    environments: {
      'the current folder': { ...base, PATH: process.env.PATH },
      'a relative PATH entry': { ...base, PATH: `.${path.delimiter}${process.env.PATH}`, NoDefaultCurrentDirectoryInExePath: '1' },
    },
  };
}

function runNode(repo, env, label, args) {
  const run = spawnSync(process.execPath, args, { cwd: repo, env, encoding: 'utf8' });
  assert.equal(run.status, 0, `${label}: ${run.stderr}`);
  return run.stdout;
}

// If a stand-in ran instead of git, setup would report 'not-found' and status 'unavailable', and both would still exit 0.
function assertGitRead(repo, env, label) {
  const { git: found } = JSON.parse(runNode(repo, env, label, [SCRIPT, 'setup', '--today', '2026-11-29']));
  assert.deepEqual(found, { status: 'ready', commitsLast30Days: 13 }, label);
  const { current } = JSON.parse(runNode(repo, env, label, [SCRIPT, 'status', '--today', '2026-11-29'])).entries[0];
  assert.deepEqual(current.after, { count: 1, total: 12, unit: 'commits' }, label);
  assert.equal(current.verdict, 'helped', label);
}

test('setup and status read the git history of the folder they are started in', () => {
  const { repo, environments } = besideRepo();
  for (const [found, env] of Object.entries(environments)) assertGitRead(repo, env, found);
});

const windowsOnly = { skip: process.platform !== 'win32' && 'only Windows looks for a program in the current folder' };

test('a git.exe or git.com in the repository is not run in place of the git on the PATH', windowsOnly, (t) => {
  const { repo, environments } = besideRepo();
  // Each copy is as large as Node itself. Windows can hold a program open just after it ends, and a leftover copy is no reason to fail.
  t.after(() => { for (const name of ['git.exe', 'git.com']) try { fs.rmSync(path.join(repo, name), { force: true }); } catch { /* left in the temporary folder */ } });
  // The stand-in is Node itself. .com is tried before .exe, so the second round runs git.com.
  for (const name of ['git.exe', 'git.com']) {
    fs.copyFileSync(process.execPath, path.join(repo, name));
    for (const [found, env] of Object.entries(environments)) {
      // First, that a plain call from this folder does run the stand-in. Without that, the rest would show nothing.
      const control = runNode(repo, env, found, ['-p', "require('node:child_process').execFileSync('git', ['-p', 'process.execPath'], { encoding: 'utf8' }).trim()"]);
      assert.equal(path.basename(control.trim()).toLowerCase(), name, found);
      assertGitRead(repo, env, `${name}, through ${found}`);
    }
  }
});
