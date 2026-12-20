// The GitHub Copilot CLI reader, checked against one real session file from
// Copilot CLI 1.0.126, cleaned for the repository as the Outcome of issue #37 lists.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { context, detect } from '../skills/retro-ledger/scripts/sources.mjs';
import { setup } from '../skills/retro-ledger/scripts/ledger.mjs';
import { SCRIPT, at, ctxFor } from './helpers.mjs';

const HOME = fileURLToPath(new URL('./fixtures/copilot-cli/home/', import.meta.url));
const ID = '5ace9c9f-7cd4-47cb-af2f-e041e8c46d86';
const FIXTURE = path.join(HOME, '.copilot', 'session-state', ID, 'events.jsonl');
const SCRATCH = '/Users/example/retro-scratch';
process.env.RETRO_LEDGER_HOME = HOME;

// Leaving home out makes context() use RETRO_LEDGER_HOME; an empty env keeps a real COPILOT_HOME out.
const copilot = (repo, home, env = {}) => detect(context(repo, { env, platform: 'linux', ...(home ? { home } : {}) })).find((s) => s.id === 'copilot-cli');

// A copy of the fixture in a temporary home, with `change` applied to its lines.
function copyHome(change = (lines) => lines) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-copilot-cli-'));
  const file = path.join(home, '.copilot', 'session-state', ID, 'events.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = fs.readFileSync(FIXTURE, 'utf8').split('\n').filter((l) => l.trim());
  fs.writeFileSync(file, change(lines).join('\n') + '\n');
  return home;
}
// Changes for copyHome: set fields of session.start's data.context, or add made-up events at the end.
const startIn = (fields) => ([first, ...rest]) => {
  const start = JSON.parse(first);
  Object.assign(start.data.context, fields);
  return [JSON.stringify(start), ...rest];
};
const append = (...events) => (lines) => [...lines, ...events.map((e) => JSON.stringify({ id: 'made-up', timestamp: '2026-12-17T09:24:10.000Z', parentId: null, ...e }))];
const TYPED = ['create hello.js that prints hi', 'no call it hi.js', 'run node missing.js', 'continue'];

test('the fixture session is found for the scratch repository and for no other folder', () => {
  const found = copilot(SCRATCH);
  assert.equal(found.status, 'ready');
  assert.equal(found.enabled, true);
  assert.equal(found.label, 'GitHub Copilot CLI');
  assert.equal(found.files, 1);
  assert.equal(found.sessions.length, 1);
  assert.equal(found.sessions[0].id, ID);
  assert.equal(found.sessions[0].start.toISOString(), '2026-12-17T09:22:40.663Z');
  const other = copilot('/Users/example/elsewhere');
  assert.equal(other.status, 'not-found');
  assert.equal(other.sessions.length, 0);
});

test('the reader takes what the person typed, one interruption and no tool errors', () => {
  const [session] = copilot(SCRATCH).sessions;
  assert.deepEqual(session.human, TYPED);
  assert.equal(session.interruptions, 1); // the abort at exit, user_abort, is not counted
  assert.equal(session.toolErrors, 0);
  assert.deepEqual(session.errors, []);
  assert.equal(JSON.stringify(session).includes('[removed for the fixture]'), false, 'text from transformedContent was read');
  assert.ok(session.human.every((h) => !h.includes('\n\n')));
});

test('a failed tool call counts once and its text is kept as an error', () => {
  const failure = { type: 'tool.execution_complete', data: { toolCallId: 'made-up', success: false, result: { content: 'Error: made-up failure' } }, id: 'made-up', timestamp: '2026-12-17T09:24:10.000Z', parentId: null };
  const [session] = copilot(SCRATCH, copyHome((lines) => [...lines, JSON.stringify(failure)])).sessions;
  assert.equal(session.toolErrors, 1);
  assert.deepEqual(session.errors, ['Error: made-up failure']);
});

test('without a git root, the working folder decides which repository a session belongs to', () => {
  const home = copyHome(([first, ...rest]) => {
    const start = JSON.parse(first);
    delete start.data.context.gitRoot;
    return [JSON.stringify(start), ...rest];
  });
  assert.equal(copilot(SCRATCH, home).sessions.length, 1);
  assert.equal(copilot('/Users/example', home).status, 'not-found');
});

test('a matched session that cannot be parsed is reported as unreadable', () => {
  const home = copyHome(([first, ...rest]) => [first, ...rest.map(() => 'not json')]);
  const found = copilot(SCRATCH, home);
  assert.equal(found.status, 'unreadable');
  assert.equal(found.files, 1);
});

test('the fixture holds no address, no other home folder and no system prompt', () => {
  const text = fs.readFileSync(FIXTURE, 'utf8');
  assert.equal(/[\w.+-]+@[\w-]+\.[\w.-]+/.test(text), false, 'the fixture holds an email address');
  const homes = new Set([...text.matchAll(/(?:Users|home)\/([^/"\\]+)/g)].map((m) => m[1]));
  assert.deepEqual([...homes], ['example']);
  const events = text.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
  assert.equal(events.length, 92);
  const system = events.filter((e) => e.type === 'system.message');
  assert.ok(system.length > 0);
  for (const { data } of system) {
    assert.ok(String(data.content).length <= 100, 'system.message content is over 100 characters');
    assert.ok((typeof data.metadata === 'string' ? data.metadata : JSON.stringify(data.metadata ?? '')).length <= 100, 'system.message metadata is over 100 characters');
  }
});

test('setup on the command line lists the source as ready, and as not enabled once disabled', () => {
  // The fixture names /Users/example/retro-scratch, which may not exist here, so
  // the same session goes under a temporary home with the folder names moved.
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-copilot-cli-'));
  const repo = path.join(home, 'Users', 'example', 'retro-scratch');
  fs.mkdirSync(repo, { recursive: true });
  const [first, ...rest] = fs.readFileSync(FIXTURE, 'utf8').split('\n').filter((l) => l.trim());
  const start = JSON.parse(first);
  start.data.context.gitRoot = start.data.context.cwd = repo;
  const file = path.join(home, '.copilot', 'session-state', ID, 'events.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, [JSON.stringify(start), ...rest].join('\n') + '\n');

  const env = { ...process.env, RETRO_LEDGER_HOME: home };
  delete env.COPILOT_HOME;
  const run = (...args) => JSON.parse(execFileSync('node', [SCRIPT, 'setup', '--repo', repo, '--today', '2026-12-20', ...args], { encoding: 'utf8', env }));
  const on = run().sources.find((s) => s.id === 'copilot-cli');
  assert.equal(on.status, 'ready');
  assert.equal(on.enabled, true);
  const off = run('--disable', 'copilot-cli').sources.find((s) => s.id === 'copilot-cli');
  assert.equal(off.enabled, false);
  assert.equal(off.status, 'off');
});

test('a failed call whose result content is not a string counts once with no error text', () => {
  const [session] = copilot(SCRATCH, copyHome(append({ type: 'tool.execution_complete', data: { success: false, result: { content: { detail: 'an object' } } } }))).sessions;
  assert.equal(session.toolErrors, 1);
  assert.deepEqual(session.errors, []);
});

test('a call with success missing or true is not counted as a failure', () => {
  const home = copyHome(append(
    { type: 'tool.execution_complete', data: { result: { content: 'Error: success is missing' } } },
    { type: 'tool.execution_complete', data: { success: true, result: { content: 'Error: printed by a call that succeeded' } } },
  ));
  const [session] = copilot(SCRATCH, home).sessions;
  assert.equal(session.toolErrors, 0);
  assert.deepEqual(session.errors, []);
});

test('a user message that opens with a tool tag is not counted as typed', () => {
  const [session] = copilot(SCRATCH, copyHome(append({ type: 'user.message', data: { content: '<system-reminder>added by the tool</system-reminder>' } }))).sessions;
  assert.deepEqual(session.human, TYPED);
});

test('another project whose folder has the same last name as the repository is not matched', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-same-name-'));
  const mine = path.join(tmp, 'mine', 'retro-scratch');
  const other = path.join(tmp, 'other', 'retro-scratch');
  const home = copyHome(startIn({ gitRoot: other, cwd: other }));
  assert.equal(copilot(mine, home).status, 'not-found');
  assert.equal(copilot(other, home).status, 'ready');
});

test('when the git root and the working folder differ, the git root decides', () => {
  const sub = path.join(SCRATCH, 'src');
  const byRoot = copyHome(startIn({ gitRoot: SCRATCH, cwd: sub }));
  assert.equal(copilot(SCRATCH, byRoot).sessions.length, 1);
  assert.equal(copilot(sub, byRoot).status, 'not-found');
  const byCwd = copyHome(startIn({ gitRoot: '/Users/example/elsewhere', cwd: SCRATCH }));
  assert.equal(copilot(SCRATCH, byCwd).status, 'not-found');
});

test('a first line that is not session.start is not matched, though it names the repository', () => {
  const home = copyHome(([first, ...rest]) => [JSON.stringify({ ...JSON.parse(first), type: 'user.message' }), ...rest]);
  assert.match(fs.readFileSync(path.join(home, '.copilot', 'session-state', ID, 'events.jsonl'), 'utf8').split('\n')[0], /retro-scratch/);
  assert.equal(copilot(SCRATCH, home).status, 'not-found');
});

test('an absolute COPILOT_HOME is followed, and .copilot in the home folder is then not read', () => {
  const moved = '/Users/example/moved';
  const env = { COPILOT_HOME: path.join(copyHome(startIn({ gitRoot: moved, cwd: moved })), '.copilot') };
  const found = copilot(moved, undefined, env);
  assert.equal(found.status, 'ready');
  assert.deepEqual(found.locations, [path.join(env.COPILOT_HOME, 'session-state', ID)]);
  assert.equal(copilot(SCRATCH, undefined, env).status, 'not-found'); // the fixture under RETRO_LEDGER_HOME
});

test('an empty or relative COPILOT_HOME is ignored, so session-state/ in the working folder is not read', () => {
  // A session for another folder, at ./session-state of the working folder.
  const work = path.join(copyHome(startIn({ gitRoot: '/Users/example/from-cwd', cwd: '/Users/example/from-cwd' })), '.copilot');
  const before = process.cwd();
  process.chdir(work);
  try {
    for (const value of ['', '.']) {
      assert.equal(copilot('/Users/example/from-cwd', undefined, { COPILOT_HOME: value }).status, 'not-found', `COPILOT_HOME=${JSON.stringify(value)}`);
      assert.deepEqual(copilot(SCRATCH, undefined, { COPILOT_HOME: value }).locations, [path.join(HOME, '.copilot', 'session-state', ID)]);
    }
  } finally {
    process.chdir(before);
  }
});

test('an empty or relative git root or working folder does not match the folder the command runs in', () => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-repo-')));
  const cases = [
    [{ gitRoot: '', cwd: SCRATCH }, 'not-found'],
    [{ gitRoot: '.', cwd: SCRATCH }, 'not-found'],
    [{ gitRoot: '', cwd: repo }, 'ready'], // the empty git root is skipped and the working folder used
    [{ gitRoot: undefined, cwd: '' }, 'not-found'], // undefined leaves gitRoot out of the JSON
  ];
  const before = process.cwd();
  process.chdir(repo);
  try {
    for (const [fields, status] of cases) assert.equal(copilot(repo, copyHome(startIn(fields))).status, status, JSON.stringify(fields));
  } finally {
    process.chdir(before);
  }
});

test('an events.jsonl that is a symbolic link is neither opened nor read', (t) => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-outside-'));
  const target = path.join(outside, 'events.jsonl');
  fs.copyFileSync(FIXTURE, target); // its first line names the scratch repository
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-copilot-cli-'));
  const link = path.join(home, '.copilot', 'session-state', ID, 'events.jsonl');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  try {
    fs.symlinkSync(target, link);
  } catch {
    t.skip('cannot create symbolic links here');
    return;
  }
  const used = [];
  for (const name of ['openSync', 'readFileSync']) {
    const original = fs[name];
    t.mock.method(fs, name, function (file, ...rest) {
      used.push(String(file));
      return original.call(this, file, ...rest);
    });
  }
  const found = copilot(SCRATCH, home);
  t.mock.restoreAll();
  assert.equal(found.status, 'not-found');
  assert.deepEqual(used.filter((f) => f === link || f === target), []);
});

test('a session-state that is not a folder gives not-found and setup still succeeds', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-copilot-cli-'));
  fs.mkdirSync(path.join(home, '.copilot'));
  fs.writeFileSync(path.join(home, '.copilot', 'session-state'), 'a file\n');
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-plain-'));
  const result = setup(ctxFor(repo, home), at('2026-12-20'));
  assert.equal(result.sources.find((s) => s.id === 'copilot-cli').status, 'not-found');
});
