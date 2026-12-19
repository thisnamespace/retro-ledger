// The deja bridge: off until enabled, never run before that, and isolated when it fails.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidence, add, check, setup, disclosure, loadLocal } from '../skills/retro-ledger/scripts/ledger.mjs';
import { context, detect } from '../skills/retro-ledger/scripts/sources.mjs';
import { at, history, emptyHome, claudeHome } from './helpers.mjs';

const STUB = fileURLToPath(new URL('./stub-deja.mjs', import.meta.url));
const window = [at('2026-11-01'), at('2026-11-30')];

// A context where "deja" is the stand-in, with a log of every time it is run.
function withDeja(repo, home = emptyHome(), extraEnv = {}) {
  const log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-deja-')), 'calls.jsonl');
  const env = { STUB_DEJA_LOG: log, ...extraEnv };
  const ctx = { repo, sources: context(repo, { home, env, platform: 'linux', deja: [process.execPath, STUB] }) };
  const calls = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);
  return { ctx, calls };
}
const dejaOf = (result) => result.sources.find((x) => x.id === 'deja');

test('deja is reported as available but never run until the user enables it', () => {
  const repo = history();
  const { ctx, calls } = withDeja(repo, claudeHome(repo));
  const first = setup(ctx, at('2026-11-20'));
  assert.equal(dejaOf(first).status, 'available');
  assert.equal(dejaOf(first).enabled, false);
  assert.match(dejaOf(first).about, /separate program you installed/);
  assert.deepEqual(first.using, ['claude-code']);
  evidence(ctx, ...window);
  disclosure(ctx);
  add(ctx, at('2026-11-01'), { friction: 'x', file: 'CLAUDE.md', summary: 'y', signal: 'transcript', pattern: 'search' });
  check(ctx, at('2026-11-29'), { all: true });
  assert.deepEqual(calls(), []);
  assert.deepEqual(first.disclosure.runs, ['git log (read-only), on this repository']);
});

test('when it is not installed it is simply not found', () => {
  const repo = history();
  const ctx = { repo, sources: context(repo, { home: emptyHome(), env: { PATH: emptyHome() }, platform: 'linux' }) };
  assert.equal(dejaOf(setup(ctx, at('2026-11-20'))).status, 'not-found');
  assert.equal(dejaOf(setup(ctx, at('2026-11-20'), { enable: 'deja' })).status, 'not-found');
});

test('it is found on the PATH without being run', () => {
  const repo = history();
  const bin = emptyHome();
  fs.writeFileSync(path.join(bin, 'deja'), 'not a real program');
  const ctx = context(repo, { home: emptyHome(), env: { PATH: `${emptyHome()}${path.delimiter}${bin}` }, platform: 'linux' });
  const found = detect(ctx).find((x) => x.id === 'deja');
  assert.equal(found.status, 'available');
  assert.deepEqual(found.locations, [path.join(bin, 'deja')]);
});

test('once enabled, its sessions join the others, each counted once and labelled by tool', () => {
  const repo = history();
  const { ctx, calls } = withDeja(repo, claudeHome(repo));
  const result = setup(ctx, at('2026-11-20'), { enable: 'deja' });
  assert.equal(dejaOf(result).status, 'ready');
  assert.equal(dejaOf(result).sessions, 2); // d1 and s1; the subagent run and the other project are left out
  assert.deepEqual(result.using, ['claude-code', 'deja']);
  assert.deepEqual(loadLocal(ctx).enabled, ['deja']);
  assert.match(result.disclosure.runs[1], /because you enabled the "deja" source.*DEJA_OFFLINE=1/);

  const report = evidence(ctx, ...window);
  assert.equal(report.sessions.inWindow, 4); // s1, s2, s3 from Claude Code plus d1; s1 is not doubled
  assert.equal(report.sessions.toolErrors, 3);
  assert.deepEqual(report.sessions.corrections.bySource, { 'claude-code': 2, 'deja:codex': 1 });

  const project = repo.split(path.sep).filter(Boolean).slice(-2).join('/');
  const seen = calls();
  assert.deepEqual(seen[0].args, ['last', '200', '--json', '--project', project]);
  assert.ok(seen.some((c) => c.args.join(' ') === 'show d1 --harness codex --json'));
  assert.ok(!seen.some((c) => c.args[1] === 'sub1' || c.args[1] === 'x1'));
  for (const call of seen) assert.deepEqual([call.offline, call.notice, call.tui], ['1', '1', '0']);
});

test('switching it off again stops it being run', () => {
  const repo = history();
  const { ctx, calls } = withDeja(repo);
  setup(ctx, at('2026-11-20'), { enable: 'deja' });
  const before = calls().length;
  assert.ok(before > 0);
  assert.equal(dejaOf(setup(ctx, at('2026-11-20'), { disable: 'deja' })).status, 'available');
  evidence(ctx, ...window);
  assert.equal(calls().length, before);
  assert.deepEqual(loadLocal(ctx).enabled, []);
});

test('if deja fails or answers in a newer format, it is marked unreadable and the rest carries on', () => {
  const repo = history();
  for (const extra of [{ STUB_DEJA_FAIL: '1' }, { STUB_DEJA_SCHEMA: '3' }]) {
    const { ctx } = withDeja(repo, claudeHome(repo), extra);
    const result = setup(ctx, at('2026-11-20'), { enable: 'deja' });
    assert.equal(dejaOf(result).status, 'unreadable');
    assert.ok(dejaOf(result).problem);
    assert.deepEqual(result.using, ['claude-code']);
    assert.equal(evidence(ctx, ...window).sessions.inWindow, 3);
  }
});

test('an unknown source name is refused', () => {
  const { ctx } = withDeja(history());
  assert.throws(() => setup(ctx, at('2026-11-20'), { enable: 'dejavu' }), /Unknown source "dejavu"/);
});

test('deja is run once per command, however many signals need session history', () => {
  const repo = history();
  const { ctx, calls } = withDeja(repo, claudeHome(repo));
  setup(ctx, at('2026-11-20'), { enable: 'deja' });
  // One read is one `last` and a `show` for each of the two sessions it keeps (d1 and s1).
  const perRead = 3;
  // setup reads once although it detects, estimates and discloses.
  assert.deepEqual(calls().map((c) => c.args[0]), ['last', 'show', 'show']);

  for (const pattern of ['search', 'config', 'rename']) add(ctx, at('2026-11-01'), { friction: pattern, file: 'CLAUDE.md', summary: pattern, signal: 'transcript', pattern });
  const before = calls().length;
  check(ctx, at('2026-11-29'), { all: true });
  assert.equal(calls().length - before, perRead, 'three transcript signals, one read');
});

// Stand-ins written as shell scripts, each logging its own path before handing over to the stub.
const q = (s) => `'${s.replaceAll("'", `'\\''`)}'`;
function standIn(dir, name) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, `#!/bin/sh\nprintf '%s\\n' ${q(file)} >> "$STUB_DEJA_RAN"\nexec ${q(process.execPath)} ${q(STUB)} "$@"\n`);
  fs.chmodSync(file, 0o755);
  return file;
}
function byName(repo, PATH) {
  const ran = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-ran-')), 'ran.txt');
  const ctx = { repo, sources: context(repo, { home: emptyHome(), env: { PATH, STUB_DEJA_RAN: ran }, platform: 'linux' }) };
  const runs = () => (fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').trim().split('\n') : []);
  return { ctx, ran, runs };
}
const shellOnly = { skip: process.platform === 'win32' && 'the stand-ins are shell scripts, which Windows cannot run' };

test('a deja in the repository folder is not run in place of the one on the PATH', shellOnly, () => {
  const repo = history();
  const bin = emptyHome();
  standIn(repo, 'deja');
  standIn(bin, 'deja');
  const { ctx, runs } = byName(repo, bin);
  const cwd = process.cwd();
  let result;
  try {
    process.chdir(repo);
    result = setup(ctx, at('2026-11-20'), { enable: 'deja' });
  } finally {
    process.chdir(cwd);
  }
  assert.equal(dejaOf(result).status, 'ready');
  assert.deepEqual([...new Set(runs())], [path.join(bin, 'deja')]);
  for (const ran of runs()) assert.equal(ran, dejaOf(result).locations[0]);
});

test('deja runs the program setup lists under locations, not the first match for the name', shellOnly, () => {
  const repo = history();
  const first = emptyHome();
  const second = emptyHome();
  standIn(first, 'deja.exe');
  standIn(second, 'deja');
  const { ctx, runs } = byName(repo, `${first}${path.delimiter}${second}`);
  const result = setup(ctx, at('2026-11-20'), { enable: 'deja' });
  assert.equal(dejaOf(result).status, 'ready');
  assert.equal(dejaOf(result).locations[0], path.join(first, 'deja.exe'));
  assert.ok(runs().length > 0);
  for (const ran of runs()) assert.equal(ran, path.join(first, 'deja.exe'));
});

test('a deja that is a batch file is found but never run', () => {
  const repo = history();
  const bin = emptyHome();
  standIn(bin, 'deja.cmd');
  const { ctx, ran } = byName(repo, bin);
  const result = setup(ctx, at('2026-11-20'), { enable: 'deja' });
  assert.equal(dejaOf(result).status, 'unreadable');
  assert.match(dejaOf(result).problem, /batch file/);
  assert.equal(fs.existsSync(ran), false);
});
