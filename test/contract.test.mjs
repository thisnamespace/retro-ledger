// The ledger file and the `status` command are what other tools build on.
// These tests hold both to the published contract.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { add, check, resolve, status, locate, loadLedger } from '../skills/retro-ledger/scripts/ledger.mjs';
import { SCRIPT, at, history, ctxFor, claudeHome, validate as check_ } from './helpers.mjs';

const SCHEMA = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../skills/retro-ledger/ledger.schema.json', import.meta.url)), 'utf8'));

const validate = (value, schema) => check_(value, schema);

// A ledger with one entry of every signal type, scored once, with one entry resolved.
function fullLedger() {
  const repo = history();
  const ctx = ctxFor(repo, claudeHome(repo));
  fs.writeFileSync(path.join(repo, 'CLAUDE.md'), '# Rules\n\n- Run the spell check before committing.\n- Look in src/ui before building a component.\n');
  const base = { file: 'CLAUDE.md', summary: 'A rule' };
  add(ctx, at('2026-11-01'), { ...base, friction: 'Typos needed follow-up commits', signal: 'commit-message', pattern: 'typo', anchor: 'Run the spell check' });
  add(ctx, at('2026-11-01'), { ...base, friction: 'Work was reverted', signal: 'revert', path: 'src/**' });
  add(ctx, at('2026-11-01'), { ...base, friction: 'Files were patched straight after', signal: 'rework', hours: '12' });
  add(ctx, at('2026-11-01'), { ...base, friction: 'A component was rebuilt', signal: 'transcript', pattern: 'component', anchor: 'Look in src/ui' });
  add(ctx, at('2026-11-01'), { ...base, friction: 'Unclear ownership', signal: 'manual' });
  return { repo, ctx };
}

test('the validator used here rejects a broken ledger', () => {
  assert.deepEqual(validate({ version: 1, entries: [] }, SCHEMA), []);
  assert.ok(validate({ version: 2, entries: [] }, SCHEMA).length);
  assert.ok(validate({ version: 1 }, SCHEMA).length);
  assert.ok(validate({ version: 1, entries: [{ id: 'one' }] }, SCHEMA).length > 5);
});

test('every ledger the scripts write matches the published schema', () => {
  const { repo, ctx } = fullLedger();
  assert.deepEqual(validate(loadLedger(repo), SCHEMA), []);
  check(ctx, at('2026-11-29'), { all: true });
  resolve(ctx, 'R-001', 'kept');
  resolve(ctx, 'R-002', 'removed');
  const ledger = loadLedger(repo);
  assert.deepEqual(validate(ledger, SCHEMA), []);
  // Every verdict the code can produce is one the schema lists.
  const verdicts = new Set(ledger.entries.flatMap((e) => e.checks.map((c) => c.verdict)));
  assert.ok(verdicts.size >= 3, `only saw ${[...verdicts]}`);
});

test('status reports the ledger as it stands and writes nothing', () => {
  const { repo, ctx } = fullLedger();
  const stamp = () => fs.readdirSync(path.join(repo, '.retro')).map((f) => `${f}:${fs.statSync(path.join(repo, '.retro', f)).mtimeMs}`).join('|');
  const before = stamp();
  const ledgerBefore = fs.readFileSync(path.join(repo, '.retro', 'ledger.json'), 'utf8');

  const early = status(ctx, at('2026-11-10'));
  assert.deepEqual(early.summary, { total: 5, active: 5, due: 0, kept: 0, removed: 0, declined: 0, byVerdict: { 'too-early': 2, untestable: 2, manual: 1 } });

  const later = status(ctx, at('2026-11-29'));
  assert.equal(later.version, 1);
  assert.equal(later.asOf, '2026-11-29');
  assert.equal(later.summary.due, 5);
  const typos = later.entries[0];
  assert.equal(typos.due, true);
  assert.equal(typos.current.verdict, 'helped');
  assert.equal(typos.lastCheck, null); // never scored with `check`
  assert.deepEqual(typos.location, { file: 'CLAUDE.md', line: 3 });
  assert.equal(later.entries[1].location, null); // recorded without an anchor

  assert.equal(stamp(), before);
  assert.equal(fs.readFileSync(path.join(repo, '.retro', 'ledger.json'), 'utf8'), ledgerBefore);

  // It agrees with what `check` then records.
  const scored = check(ctx, at('2026-11-29'));
  assert.deepEqual(scored.map((r) => r.verdict), later.entries.map((e) => e.current.verdict));
  resolve(ctx, 'R-001', 'kept');
  const after = status(ctx, at('2026-11-29'));
  assert.equal(after.entries[0].current, null);
  assert.equal(after.entries[0].lastCheck.verdict, 'helped');
  assert.deepEqual([after.summary.active, after.summary.kept, after.summary.due], [4, 1, 4]);
});

test('status on a repository with no ledger creates nothing', () => {
  const repo = history();
  const result = JSON.parse(execFileSync('node', [SCRIPT, 'status', '--repo', repo, '--today', '2026-11-29'], { encoding: 'utf8', env: { ...process.env, RETRO_LEDGER_HOME: claudeHome(repo) } }));
  assert.deepEqual(result.summary, { total: 0, active: 0, due: 0, kept: 0, removed: 0, declined: 0, byVerdict: {} });
  assert.equal(fs.existsSync(path.join(repo, '.retro')), false);
  execFileSync('node', [SCRIPT, 'check', '--repo', repo, '--today', '2026-11-29']);
  assert.equal(fs.existsSync(path.join(repo, '.retro')), false); // check with nothing to score writes nothing either
});

test('a rule is found by its anchor wherever it moves, and reported missing once it is gone', () => {
  const { repo } = fullLedger();
  const change = loadLedger(repo).entries[3].change;
  assert.deepEqual(locate(repo, change), { file: 'CLAUDE.md', line: 4 });
  const file = path.join(repo, 'CLAUDE.md');
  fs.writeFileSync(file, `intro\n\nmore\n${fs.readFileSync(file, 'utf8')}`);
  assert.deepEqual(locate(repo, change), { file: 'CLAUDE.md', line: 7 });
  fs.writeFileSync(file, '# Rules\n');
  assert.deepEqual(locate(repo, change), { file: 'CLAUDE.md', line: null });
  fs.rmSync(file);
  assert.deepEqual(locate(repo, change), { file: 'CLAUDE.md', line: null });
});

test('add refuses an anchor that is not in the file, a multi-line anchor, and a file outside the repository', () => {
  const repo = history();
  const ctx = ctxFor(repo);
  fs.writeFileSync(path.join(repo, 'AGENTS.md'), '- Keep commits small.\n');
  const base = { friction: 'x', summary: 'y', signal: 'manual' };
  assert.throws(() => add(ctx, at('2026-11-29'), { ...base, file: 'AGENTS.md', anchor: 'Keep commits tiny' }), /must be text that appears in AGENTS.md/);
  assert.throws(() => add(ctx, at('2026-11-29'), { ...base, file: 'AGENTS.md', anchor: 'Keep\ncommits' }), /single line/);
  assert.throws(() => add(ctx, at('2026-11-29'), { ...base, file: '../outside.md' }), /inside this repository/);
  assert.throws(() => add(ctx, at('2026-11-29'), { ...base, file: path.resolve(repo, '..', 'x.md') }), /inside this repository/);
  assert.equal(fs.existsSync(path.join(repo, '.retro', 'ledger.json')), false);
  assert.equal(add(ctx, at('2026-11-29'), { ...base, file: 'AGENTS.md', anchor: 'Keep commits small' }).change.anchor, 'Keep commits small');
  // A ledger edited by hand to point outside the repository is not followed.
  assert.deepEqual(locate(repo, { file: '../../etc/hosts', anchor: 'localhost' }), { file: '../../etc/hosts', line: null });
});

test('status --within adds dueSoon, counting entries already due', () => {
  const { repo } = fullLedger(); // five entries, all with reviewAfter 2026-11-15
  const run = (...args) => JSON.parse(execFileSync('node', [SCRIPT, 'status', '--repo', repo, '--today', '2026-11-29', ...args], { encoding: 'utf8', env: { ...process.env, RETRO_LEDGER_HOME: claudeHome(repo) } }));
  assert.equal(run('--within', '7').summary.dueSoon, 5); // already due counts
  assert.equal(run('--within', '1').summary.dueSoon, 5);
  assert.equal(run('--within', '365').summary.dueSoon, 5);
  const early = (days) => JSON.parse(execFileSync('node', [SCRIPT, 'status', '--repo', repo, '--today', '2026-11-10', '--within', days], { encoding: 'utf8', env: { ...process.env, RETRO_LEDGER_HOME: claudeHome(repo) } })).summary;
  assert.equal(early('4').dueSoon, 0); // 10 Nov + 4 = 14 Nov, before the 15th
  assert.equal(early('5').dueSoon, 5); // the boundary day is included
  assert.equal('dueSoon' in run().summary, false);
  assert.deepEqual(Object.keys(run().summary), ['total', 'active', 'due', 'kept', 'removed', 'declined', 'byVerdict']);
});

test('status --within refuses a value outside 1 to 365', () => {
  const { repo } = fullLedger();
  for (const bad of ['0', '366', '1.5', 'soon']) {
    assert.throws(
      () => execFileSync('node', [SCRIPT, 'status', '--repo', repo, '--today', '2026-11-29', '--within', bad], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, RETRO_LEDGER_HOME: claudeHome(repo) } }),
      (error) => String(error.stderr).includes('--within must be a whole number from 1 to 365'),
      bad,
    );
  }
});

test('status --within writes no file and adds nothing to the audit log', () => {
  const { repo } = fullLedger();
  const dir = path.join(repo, '.retro');
  const stamp = () => fs.readdirSync(dir).sort().map((f) => `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}:${fs.readFileSync(path.join(dir, f), 'utf8')}`).join('|');
  const before = stamp();
  execFileSync('node', [SCRIPT, 'status', '--repo', repo, '--today', '2026-11-29', '--within', '7'], { env: { ...process.env, RETRO_LEDGER_HOME: claudeHome(repo) } });
  assert.equal(stamp(), before);
});
