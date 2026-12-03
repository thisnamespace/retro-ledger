// When no Claude Code history is found for the repository, setup says why,
// without showing other projects' folder names or opening anything in them.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { setup, disclosure } from '../skills/retro-ledger/scripts/ledger.mjs';
import { at, history, emptyHome, ctxFor, write, claudeHome } from './helpers.mjs';

const projects = (home) => path.join(home, '.claude', 'projects');
const claude = (result) => result.sources.find((s) => s.id === 'claude-code');
const today = at('2026-11-29');

test('with no projects folder, the note says there is no Claude Code history on this machine', () => {
  const home = emptyHome();
  const found = claude(setup(ctxFor(history(), home), today));
  assert.equal(found.status, 'not-found');
  assert.equal(found.note, `There is no ${projects(home)} folder, so Claude Code has kept no session history on this machine.`);
  assert.equal(found.listed, undefined, 'nothing was listed, so nothing is reported as read');
});

test('with an empty projects folder, the note says so', () => {
  const home = emptyHome();
  fs.mkdirSync(projects(home), { recursive: true });
  const found = claude(setup(ctxFor(history(), home), today));
  assert.equal(found.note, `${projects(home)} holds no project folders, so Claude Code has kept no session history on this machine.`);
});

test('with another project folder, the note counts it, never names it, and nothing inside it is opened', (t) => {
  const repo = history();
  const home = emptyHome();
  const other = path.join(projects(home), '-home-someone-secret-client');
  write(path.join(other, 's1.jsonl'), [{ type: 'user', message: { role: 'user', content: 'private words' } }]);
  write(path.join(projects(home), '-home-another-thing', 's2.jsonl'), ['{}']);

  const opened = [];
  for (const name of ['readFileSync', 'readdirSync', 'statSync', 'openSync']) {
    const original = fs[name];
    t.mock.method(fs, name, function (target, ...rest) {
      opened.push(String(target));
      return original.call(this, target, ...rest);
    });
  }
  const ctx = ctxFor(repo, home);
  const result = setup(ctx, today);
  const report = disclosure(ctx);
  t.mock.restoreAll();

  const found = claude(result);
  assert.equal(found.status, 'not-found');
  assert.match(found.note, /holds 2 other project folders but none for this repository/);
  assert.match(found.note, /sessions started in a different directory are not read/);
  const printed = JSON.stringify({ result, report });
  assert.ok(!printed.includes('secret-client') && !printed.includes('another-thing'), 'a folder name was shown');
  assert.ok(!printed.includes('private words'), 'session text was shown');
  assert.ok(!opened.some((p) => p.startsWith(other)), `opened inside another project: ${opened.filter((p) => p.startsWith(other))}`);
  assert.ok(report.reads.some((r) => r.startsWith(projects(home)) && r.includes('the names of its folders, counted')));
});

test('with exactly one other project folder, the note uses the singular', () => {
  const home = emptyHome();
  fs.mkdirSync(path.join(projects(home), '-home-elsewhere'), { recursive: true });
  const found = claude(setup(ctxFor(history(), home), today));
  assert.match(found.note, /holds 1 other project folder but none/);
});

test("with the repository's own folder present but empty, the note says it holds no sessions", () => {
  const repo = history();
  const home = emptyHome();
  const own = path.join(projects(home), path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(own, { recursive: true });
  const found = claude(setup(ctxFor(repo, home), today));
  assert.equal(found.note, `${own} holds no session files.`);
  assert.equal(found.listed, undefined);
});

test('when history is found there is no note, and the disclosure lists no folder names read', () => {
  const repo = history();
  const ctx = ctxFor(repo, claudeHome(repo));
  const found = claude(setup(ctx, today));
  assert.equal(found.status, 'ready');
  assert.equal(found.note, undefined);
  assert.ok(!disclosure(ctx).reads.some((r) => r.includes('the names of its folders')));
});
