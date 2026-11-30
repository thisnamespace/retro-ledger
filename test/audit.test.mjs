// The audit log: what each run did and shared, in metadata only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  setup, evidence, add, decline, check, resolve, status, lessons, disclosure, log, loadLedger,
} from '../skills/retro-ledger/scripts/ledger.mjs';
import { SCRIPT, at, history, ctxFor, claudeHome, copilotHome, validate } from './helpers.mjs';

const SCHEMA = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../skills/retro-ledger/audit.schema.json', import.meta.url)), 'utf8'));
const window = [at('2026-11-01'), at('2026-11-30')];
const TYPED = ['existing Input component', 'the test is right', 'touch the API layer', 'no, shorter', 'add a search box',
  'fix the failing test', 'add paging to the list', 'no such file or directory', 'context mismatch in list.js'];
const lines = (repo) => {
  const file = path.join(repo, '.retro', 'audit.jsonl');
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};
const rule = { file: 'CLAUDE.md', summary: 'A rule' };

function full() {
  const repo = history();
  return { repo, ctx: ctxFor(repo, copilotHome(repo, claudeHome(repo))) };
}

test('each command that changes something is logged once, in order, and read-only commands are not', () => {
  const { repo, ctx } = full();
  setup(ctx, at('2026-11-01'));
  add(ctx, at('2026-11-01'), { ...rule, friction: 'Typos', signal: 'commit-message', pattern: 'typo', kind: 'check' });
  decline(ctx, at('2026-11-02'), { friction: 'Slow tests', summary: 'Run changed tests only', kind: 'instruction', reason: 'Too risky' });
  evidence(ctx, ...window);
  check(ctx, at('2026-11-29'));
  resolve(ctx, 'R-001', 'kept', { today: at('2026-11-29') });
  const logged = lines(repo).length;
  status(ctx, at('2026-11-29'));
  lessons(ctx);
  disclosure(ctx);
  log(ctx);
  check(ctx, at('2026-11-29')); // nothing left to score
  assert.equal(lines(repo).length, logged);

  assert.deepEqual(lines(repo).map((l) => l.command), ['setup', 'add', 'decline', 'evidence', 'check', 'resolve']);
  for (const line of lines(repo)) assert.deepEqual(validate(line, SCHEMA), [], JSON.stringify(line));
  const [, added, declined, , checked, resolved] = lines(repo);
  assert.equal(added.at, '2026-11-01T00:00:00.000Z');
  assert.deepEqual(added.details, { id: 'R-001', file: 'CLAUDE.md', kind: 'check', signal: 'commit-message', playbook: null, baseline: { count: 4, total: 13, unit: 'commits' } });
  assert.deepEqual(declined.details, { id: 'D-001', kind: 'instruction', playbook: null, reasonGiven: true });
  assert.deepEqual(checked.details, { results: [{ id: 'R-001', verdict: 'helped' }] });
  assert.deepEqual(resolved.details, { id: 'R-001', status: 'kept', reasonGiven: false });
});

test('evidence logs how much session text went to the model, and none of the text itself', () => {
  const { repo, ctx } = full();
  setup(ctx, at('2026-11-20'));
  evidence(ctx, ...window);
  setup(ctx, at('2026-11-20'), { share: 'corrections,errors' });
  const report = evidence(ctx, ...window);

  const runs = lines(repo).filter((l) => l.command === 'evidence');
  assert.deepEqual(runs[0].details.shared, { corrections: 'off', requests: 'off', errors: 'off' });
  assert.equal(runs[0].details.approxTokensOfSessionText, 0);
  assert.deepEqual(runs[1].details.shared, { corrections: 4, requests: 'off', errors: 2 });
  assert.equal(runs[1].details.approxTokensOfSessionText, report.size.ofWhichSessionText);
  assert.ok(runs[1].details.approxTokensOfSessionText > 0);
  assert.equal(runs[1].details.sessionsRead, 6);
  assert.deepEqual(runs[1].details.using, ['claude-code', 'copilot-vscode']);
  assert.deepEqual(runs[1].details.window, { from: '2026-11-01', to: '2026-11-30' });

  const text = fs.readFileSync(path.join(repo, '.retro', 'audit.jsonl'), 'utf8');
  for (const phrase of TYPED) assert.equal(text.includes(phrase), false, `"${phrase}" was written to the audit log`);
});

test('setup logs exactly which settings changed', () => {
  const { repo, ctx } = full();
  setup(ctx, at('2026-11-20'));
  setup(ctx, at('2026-11-20')); // changes nothing, so it is not logged
  setup(ctx, at('2026-11-21'), { share: 'corrections', disable: 'copilot-vscode' });
  setup(ctx, at('2026-11-22'), { share: 'none', enable: 'copilot-vscode' });
  assert.equal(lines(repo).length, 3);
  const [first, changed, reverted] = lines(repo).map((l) => l.details);
  assert.equal(first.firstRun, true);
  assert.deepEqual(first.changes, []);
  assert.deepEqual(first.sharing, { corrections: false, requests: false, errors: false });
  assert.equal(changed.firstRun, false);
  assert.deepEqual(changed.changes, [
    { setting: 'share.corrections', from: false, to: true },
    { setting: 'source.copilot-vscode', from: true, to: false },
  ]);
  assert.deepEqual(changed.using, ['claude-code']);
  assert.deepEqual(reverted.changes, [
    { setting: 'share.corrections', from: true, to: false },
    { setting: 'source.copilot-vscode', from: false, to: true },
  ]);
});

test('the agent is recorded as reported, marked unverified, and must be one short line', () => {
  const { repo, ctx } = full();
  evidence({ ...ctx, agent: 'Claude Code / claude-opus-5-5' }, ...window);
  evidence(ctx, ...window);
  const [named, unnamed] = lines(repo);
  assert.equal(named.agent, 'Claude Code / claude-opus-5-5');
  assert.equal(named.agentVerified, false);
  assert.equal('agent' in unnamed, false);
  assert.throws(() => evidence({ ...ctx, agent: 'two\nlines' }, ...window), /single line/);
  assert.throws(() => evidence({ ...ctx, agent: 'x'.repeat(121) }, ...window), /at most 120/);
  assert.equal(lines(repo).length, 2);
});

test('log reads the history with totals, filters and limits, and writes nothing', () => {
  const { repo, ctx } = full();
  setup(ctx, at('2026-11-20'), { share: 'all' });
  evidence(ctx, ...window);
  evidence(ctx, ...window);
  add(ctx, at('2026-11-01'), { ...rule, friction: 'Typos', signal: 'manual' });
  const firstAt = lines(repo)[0].at;
  // The log it reads is the one on this machine; the copy in .retro/ matches it.
  const machine = log(ctx).file;
  assert.ok(!machine.startsWith(repo));
  assert.equal(fs.readFileSync(machine, 'utf8'), fs.readFileSync(path.join(repo, '.retro', 'audit.jsonl'), 'utf8'));
  fs.appendFileSync(machine, 'not json\n');
  const before = fs.readFileSync(machine, 'utf8');

  const all = log(ctx);
  assert.equal(all.total, 4);
  assert.equal(all.unreadableLines, 1);
  assert.deepEqual(all.totals.runs, { setup: 1, evidence: 2, add: 1 });
  assert.deepEqual(all.totals.itemsShared, { corrections: 8, requests: 12, errors: 4 });
  assert.ok(all.totals.approxTokensOfSessionTextShared > 0);
  assert.ok(all.totals.approxTokensOfReports > all.totals.approxTokensOfSessionTextShared);
  assert.equal(all.totals.since, firstAt);
  assert.deepEqual(log(ctx, { command: 'evidence' }).entries.map((e) => e.command), ['evidence', 'evidence']);
  assert.deepEqual(log(ctx, { limit: 1 }).entries.map((e) => e.command), ['add']);
  assert.equal(fs.readFileSync(machine, 'utf8'), before);

  const empty = history();
  assert.deepEqual(log(ctxFor(empty)).totals.runs, {});
  assert.equal(fs.existsSync(path.join(empty, '.retro')), false);
});

test('the audit log is kept out of git even when setup has never run, and other ignore lines are kept', () => {
  const repo = history();
  const ctx = ctxFor(repo);
  add(ctx, at('2026-11-01'), { ...rule, friction: 'x', signal: 'manual' });
  assert.equal(fs.readFileSync(path.join(repo, '.retro', '.gitignore'), 'utf8'), 'local.json\naudit.jsonl\nledger.lock\n');
  const tracked = execFileSync('git', ['-C', repo, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8' });
  assert.match(tracked, /\.retro\/ledger\.json/);
  assert.doesNotMatch(tracked, /audit\.jsonl/);

  fs.writeFileSync(path.join(repo, '.retro', '.gitignore'), 'notes.md\n');
  decline(ctx, at('2026-11-02'), { friction: 'y', summary: 'z' });
  assert.equal(fs.readFileSync(path.join(repo, '.retro', '.gitignore'), 'utf8'), 'notes.md\nlocal.json\naudit.jsonl\nledger.lock\n');
});

test('if the audit log cannot be written, nothing is printed and nothing is changed', () => {
  const { repo, ctx } = full();
  setup(ctx, at('2026-11-20'), { share: 'all' });
  const file = path.join(repo, '.retro', 'audit.jsonl');
  fs.rmSync(file);
  fs.mkdirSync(file); // appending to a directory fails on every platform
  const env = { ...process.env, RETRO_LEDGER_HOME: ctx.sources.home };
  const run = (...args) => spawnSync('node', [SCRIPT, ...args, '--repo', repo, '--today', '2026-11-29'], { encoding: 'utf8', env });
  const shown = run('evidence');
  assert.notEqual(shown.status, 0);
  assert.equal(shown.stdout, '');
  for (const phrase of TYPED) assert.equal(shown.stderr.includes(phrase), false);
  assert.notEqual(run('add', '--friction', 'x', '--file', 'CLAUDE.md', '--summary', 'y', '--signal', 'manual').status, 0);
  assert.equal(fs.existsSync(path.join(repo, '.retro', 'ledger.json')), false);
  assert.equal(run('status').status, 0); // read-only commands still work
});

test('the command line takes --agent and prints the log', () => {
  const { repo, ctx } = full();
  const env = { ...process.env, RETRO_LEDGER_HOME: ctx.sources.home };
  const run = (...args) => JSON.parse(execFileSync('node', [SCRIPT, ...args, '--repo', repo, '--today', '2026-11-29'], { encoding: 'utf8', env }));
  run('setup', '--agent', 'GitHub Copilot / auto');
  run('evidence', '--agent', 'GitHub Copilot / auto');
  const shown = run('log');
  assert.deepEqual(shown.entries.map((e) => [e.command, e.agent]), [['setup', 'GitHub Copilot / auto'], ['evidence', 'GitHub Copilot / auto']]);
  assert.equal(loadLedger(repo).entries.length, 0);
});
