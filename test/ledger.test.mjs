import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  globToRegExp, gitCommits, isRevert, followUps,
  measure, verdict, evidence, add, check, resolve, loadLedger, setup, loadLocal,
} from '../skills/retro-ledger/scripts/ledger.mjs';
import { detect, readSessions } from '../skills/retro-ledger/scripts/sources.mjs';
import { SCRIPT, at, makeRepo, history, emptyHome, ctxFor, write, claudeHome, copilotHome } from './helpers.mjs';

test('globToRegExp matches paths the way a reader expects', () => {
  assert.ok(globToRegExp('src/**').test('src/a/b.js'));
  assert.ok(globToRegExp('src/*.js').test('src/a.js'));
  assert.ok(!globToRegExp('src/*.js').test('src/a/b.js'));
  assert.ok(globToRegExp('**/*.test.js').test('pkg/x/y.test.js'));
  assert.ok(!globToRegExp('docs/**').test('src/docs.md'));
});

test('gitCommits returns commits oldest first with their files', () => {
  const commits = gitCommits(history(), at('2026-10-01'), at('2026-11-01'));
  assert.equal(commits.length, 13);
  assert.equal(commits[0].subject, 'feat: list');
  assert.deepEqual(commits[0].files, ['docs/x.md']);
  assert.equal(commits.filter(isRevert).length, 1);
});

test('followUps counts a second commit to the same file within the window', () => {
  const { repo, commit } = makeRepo();
  commit('2026-11-01', 'feat: a', ['src/a.js']);
  commit('2026-11-01', 'fix a', ['src/a.js']);
  commit('2026-11-10', 'feat: more a', ['src/a.js']);
  commit('2026-11-10', 'feat: b', ['src/b.js']);
  const commits = gitCommits(repo, at('2026-10-01'), at('2026-12-01'));
  const hits = followUps(commits, 24);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].commit.subject, 'fix a');
  assert.equal(followUps(commits, 24, globToRegExp('src/b.js')).length, 0);
});

test('a change that halves the signal is reported as helped', () => {
  const ctx = ctxFor(history());
  const entry = add(ctx, at('2026-11-01'), { friction: 'Typos needed follow-up commits', file: 'CLAUDE.md', summary: 'Run the spell check before committing', signal: 'commit-message', pattern: 'typo' });
  assert.equal(entry.id, 'R-001');
  assert.deepEqual(entry.baseline, { days: 30, count: 4, total: 13, unit: 'commits' });
  assert.equal(entry.reviewAfter, '2026-11-15');
  const [result] = check(ctx, at('2026-11-29'));
  assert.equal(result.verdict, 'helped');
  assert.match(result.why, /4 of 13 commits before \(31%\), 1 of 12 after \(8%\)/);
  assert.equal(loadLedger(ctx.repo).entries[0].checks.length, 1);
});

test('a signal that never fired before the change is untestable', () => {
  const ctx = ctxFor(history());
  add(ctx, at('2026-11-01'), { friction: 'x', file: 'CLAUDE.md', summary: 'y', signal: 'commit-message', pattern: 'never-seen' });
  assert.equal(check(ctx, at('2026-11-29'))[0].verdict, 'untestable');
});

test('a signal that stays at the same rate is no-effect', () => {
  const ctx = ctxFor(history());
  add(ctx, at('2026-11-01'), { friction: 'x', file: 'CLAUDE.md', summary: 'y', signal: 'commit-message', pattern: '^feat' });
  const [result] = check(ctx, at('2026-11-29'));
  assert.equal(result.verdict, 'no-effect');
});

test('too few commits since the change is too-early, and entries not yet due are skipped', () => {
  const ctx = ctxFor(history());
  add(ctx, at('2026-11-01'), { friction: 'x', file: 'CLAUDE.md', summary: 'y', signal: 'commit-message', pattern: 'typo' });
  assert.deepEqual(check(ctx, at('2026-11-06')), []);
  assert.equal(check(ctx, at('2026-11-06'), { all: true })[0].verdict, 'too-early');
});

test('revert signal, path scoping and resolve', () => {
  const ctx = ctxFor(history());
  assert.deepEqual(measure({ type: 'revert' }, at('2026-10-01'), at('2026-11-01'), ctx), { count: 1, total: 13, unit: 'commits' });
  assert.deepEqual(measure({ type: 'commit-message', pattern: 'typo', path: 'docs/**' }, at('2026-10-01'), at('2026-11-01'), ctx), { count: 1, total: 4, unit: 'commits' });
  add(ctx, at('2026-11-01'), { friction: 'x', file: 'CLAUDE.md', summary: 'y', signal: 'manual' });
  assert.equal(check(ctx, at('2026-11-29'))[0].verdict, 'manual');
  assert.equal(resolve(ctx, 'R-001', 'removed').status, 'removed');
  assert.deepEqual(check(ctx, at('2026-12-29'), { all: true }), []);
});

test('verdict marks a thin baseline as low confidence and a partial drop as inconclusive', () => {
  const signal = { type: 'revert' };
  assert.equal(verdict(signal, { count: 2, total: 20, unit: 'commits' }, { count: 0, total: 20, unit: 'commits' }).confidence, 'low');
  assert.equal(verdict(signal, { count: 10, total: 20, unit: 'commits' }, { count: 7, total: 20, unit: 'commits' }).verdict, 'inconclusive');
});

const window = [at('2026-11-01'), at('2026-11-30')];

test('Claude Code: keeps what the human typed and counts errors and interruptions', () => {
  const repo = history();
  const { detected, sessions } = readSessions(ctxFor(repo, claudeHome(repo)).sources, ...window);
  assert.equal(detected.find((d) => d.id === 'claude-code').status, 'ready');
  assert.equal(detected.find((d) => d.id === 'copilot-vscode').status, 'not-found');
  assert.deepEqual(sessions.map((s) => s.id).sort(), ['s1', 's2', 's3']);
  const s1 = sessions.find((s) => s.id === 's1');
  assert.deepEqual(s1.human, ['add a search box', 'no, use the existing Input component']);
  assert.equal(s1.toolErrors, 1);
  assert.deepEqual(s1.errors, ['ENOENT: no such file or directory, open src/missing.js']);
  assert.equal(s1.interruptions, 1);
});

test('Copilot Chat: reads both stores for this project only, without double counting', () => {
  const repo = history();
  const { detected, sessions } = readSessions(ctxFor(repo, copilotHome(repo)).sources, ...window);
  const copilot = detected.find((d) => d.id === 'copilot-vscode');
  assert.equal(copilot.status, 'ready');
  assert.equal(copilot.files, 3);
  assert.deepEqual(sessions.map((s) => s.id).sort(), ['c1', 'c2', 'c3']);
  const byId = Object.fromEntries(sessions.map((s) => [s.id, s]));
  assert.deepEqual(byId.c1.human, ['add paging to the list', "don't touch the API layer"]);
  assert.equal(byId.c1.toolErrors, 1);
  assert.deepEqual(byId.c1.errors, ['Applying patch failed: context mismatch in list.js']);
  assert.deepEqual(byId.c2.human, ['write the changelog', 'no, shorter']);
  assert.deepEqual(byId.c3.human, ['bump the version']);
  assert.equal(byId.c3.start.toISOString(), '2026-11-15T10:00:00.000Z');
});

test('Copilot Chat: found on macOS paths, matching the folder without regard to case', () => {
  const repo = history();
  const home = copilotHome(repo, emptyHome(), path.join('Library', 'Application Support', 'Code - Insiders', 'User'));
  const upper = { ...ctxFor(repo, home, 'darwin').sources, repo: repo.toUpperCase() };
  assert.equal(detect(upper).find((d) => d.id === 'copilot-vscode').status, 'ready');
  assert.equal(detect({ ...upper, platform: 'linux' }).find((d) => d.id === 'copilot-vscode').status, 'not-found');
});

test('files that exist but yield no messages are reported as unreadable', () => {
  const repo = history();
  const home = emptyHome();
  const mine = path.join(home, '.config', 'Code', 'User', 'workspaceStorage', 'aaa111');
  write(path.join(mine, 'workspace.json'), [{ folder: pathToFileURL(repo).href }]);
  write(path.join(mine, 'GitHub.copilot-chat', 'transcripts', 'c1.jsonl'), [{ type: 'user.message', data: { somethingNew: { nested: 'hello' } } }]);
  const copilot = detect(ctxFor(repo, home).sources).find((d) => d.id === 'copilot-vscode');
  assert.equal(copilot.status, 'unreadable');
  assert.equal(copilot.files, 1);
});

test('sessions from every source are combined for signals and evidence', () => {
  const repo = history();
  const ctx = ctxFor(repo, copilotHome(repo, claudeHome(repo)));
  assert.deepEqual(measure({ type: 'transcript', pattern: 'existing .* component' }, ...window, ctx), { count: 1, total: 6, unit: 'sessions' });
  const report = evidence(ctx, ...window);
  assert.equal(report.git.commits, 12);
  assert.equal(report.git.fixups.length, 1);
  assert.deepEqual(report.sessions.sources, [
    { id: 'claude-code', status: 'ready', enabled: true, sessionsFound: 4 },
    { id: 'copilot-vscode', status: 'ready', enabled: true, sessionsFound: 3 },
    { id: 'deja', status: 'not-found', enabled: false, sessionsFound: 0 },
    { id: 'copilot-cli', status: 'not-found', enabled: true, sessionsFound: 0 },
  ]);
  assert.equal(report.sessions.inWindow, 6);
  assert.equal(report.sessions.toolErrors, 2);
  assert.equal(report.sessions.interruptions, 1);
  assert.deepEqual(report.sessions.corrections, { count: 4, bySource: { 'claude-code': 2, 'copilot-vscode': 2 } });
  assert.deepEqual(report.sessions.shared, { corrections: 'off', requests: 'off', errors: 'off' });
});

test('setup reports what it found, keeps its notes out of git, and remembers disabled sources', () => {
  const repo = history();
  const ctx = ctxFor(repo, copilotHome(repo, claudeHome(repo)));
  const first = setup(ctx, at('2026-11-29'));
  assert.deepEqual(first.git, { status: 'ready', commitsLast30Days: 13 });
  assert.deepEqual(first.using, ['claude-code', 'copilot-vscode']);
  assert.equal(first.sources[0].messages, 6);
  assert.equal(fs.readFileSync(path.join(repo, '.retro', '.gitignore'), 'utf8'), 'local.json\naudit.jsonl\nledger.lock\n');
  const off = setup(ctx, at('2026-11-29'), { disable: 'copilot-vscode' });
  assert.deepEqual(off.using, ['claude-code']);
  assert.equal(off.sources[1].status, 'off'); // not looked for, not read
  assert.equal(off.disclosure.reads.some((r) => r.includes('Copilot')), false);
  assert.deepEqual(loadLocal(ctx).disabled, ['copilot-vscode']);
  assert.equal(evidence(ctx, ...window).sessions.inWindow, 3);
  assert.deepEqual(setup(ctx, at('2026-11-29')).using, ['claude-code']); // still off on a plain re-run
  assert.deepEqual(setup(ctx, at('2026-11-29'), { enable: 'copilot-vscode' }).using, ['claude-code', 'copilot-vscode']);
});

test('with no session history at all, setup says so and git still works', () => {
  const ctx = ctxFor(history());
  const result = setup(ctx, at('2026-11-29'));
  assert.deepEqual(result.using, []);
  assert.deepEqual(result.sources.map((x) => x.status), ['not-found', 'not-found', 'not-found', 'not-found']);
  assert.equal(evidence(ctx, ...window).git.commits, 12);
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-plain-'));
  assert.equal(setup(ctxFor(plain), at('2026-11-29')).git.status, 'not-found');
});

test('the command line prints JSON and reports usage errors', () => {
  const repo = history();
  const env = { ...process.env, RETRO_LEDGER_HOME: claudeHome(repo) };
  const run = (...args) => JSON.parse(execFileSync('node', [SCRIPT, ...args, '--repo', repo], { encoding: 'utf8', env }));
  assert.deepEqual(run('setup', '--today', '2026-11-29').using, ['claude-code']);
  const report = run('evidence', '--today', '2026-11-29', '--days', '28');
  assert.equal(report.git.commits, 12);
  assert.equal(report.sessions.inWindow, 3);
  const entry = run('add', '--today', '2026-11-01', '--friction', 'Typos', '--file', 'AGENTS.md', '--summary', 'Spell check', '--signal', 'commit-message', '--pattern', 'typo');
  assert.equal(entry.baseline.count, 4);
  assert.equal(run('check', '--today', '2026-11-29')[0].verdict, 'helped');
  assert.equal(run('list').length, 1);
  assert.throws(() => execFileSync('node', [SCRIPT, 'add', '--repo', repo, '--signal', 'transcript'], { stdio: 'pipe' }));
});
