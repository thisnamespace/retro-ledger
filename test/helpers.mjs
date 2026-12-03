// Shared fixtures: a scripted git history and fake home directories holding
// session files in each tool's layout. Tests never touch the real home.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { context } from '../skills/retro-ledger/scripts/sources.mjs';

export const SCRIPT = fileURLToPath(new URL('../skills/retro-ledger/scripts/ledger.mjs', import.meta.url));
export const at = (s) => new Date(s);

export function makeRepo() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-'));
  const git = (args, env = {}) => execFileSync('git', ['-C', repo, ...args], { env: { ...process.env, ...env }, stdio: 'pipe' });
  git(['init', '-q', '-b', 'main']);
  git(['config', 'user.email', 'test@example.com']);
  git(['config', 'user.name', 'Test']);
  let n = 0;
  const commit = (date, subject, files = ['src/a.js'], body = '') => {
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
      fs.writeFileSync(path.join(repo, f), `${++n}\n`);
    }
    git(['add', '-A']);
    const stamp = `${date}T12:00:00Z`;
    git(['commit', '-q', '-m', subject, ...(body ? ['-m', body] : [])], { GIT_AUTHOR_DATE: stamp, GIT_COMMITTER_DATE: stamp });
  };
  return { repo, commit };
}

// 12 commits in October with 4 typo fix-ups and a revert, then 12 in November with 1 typo fix-up.
export function history() {
  const { repo, commit } = makeRepo();
  const october = ['feat: list', 'fix typo', 'feat: search', 'fix typo in search', 'docs: readme', 'typo', 'feat: sort',
    'refactor: sort', 'oops, typo again', 'feat: paging', 'chore: deps', 'feat: filters'];
  october.forEach((subject, i) => commit(`2026-10-${String(5 + i * 2).padStart(2, '0')}`, subject, [i % 3 === 0 ? 'docs/x.md' : 'src/a.js']));
  commit('2026-10-30', 'Revert "feat: filters"', ['src/a.js'], 'This reverts commit abc123.');
  const november = ['feat: export', 'feat: import', 'fix typo', 'feat: auth', 'docs: api', 'feat: roles', 'chore: ci',
    'feat: audit', 'refactor: auth', 'feat: sso', 'docs: sso', 'feat: tokens'];
  november.forEach((subject, i) => commit(`2026-11-${String(3 + i * 2).padStart(2, '0')}`, subject, ['src/b.js']));
  return repo;
}

// A context whose home directory is a temp folder, so tests never read the real one.
export const emptyHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-home-'));
export const ctxFor = (repo, home = emptyHome(), platform = 'linux') => ({ repo, sources: context(repo, { home, env: {}, platform }) });

export const write = (file, lines) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n');
};

// Claude Code history for `repo` inside a fake home.
export function claudeHome(repo, home = emptyHome()) {
  const dir = path.join(home, '.claude', 'projects', path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'));
  const session = (name, start, lines) => write(path.join(dir, `${name}.jsonl`),
    lines.map((l, i) => ({ timestamp: new Date(+at(start) + i * 1000).toISOString(), sessionId: name, ...l })));
  const user = (content, extra = {}) => ({ type: 'user', message: { role: 'user', content }, ...extra });
  const assistant = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] } };
  session('s1', '2026-11-10T09:00:00Z', [
    user('add a search box'), assistant,
    user([{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'ENOENT: no such file or directory, open src/missing.js' }]),
    user('no, use the existing Input component'),
    user([{ type: 'text', text: '[Request interrupted by user]' }]),
    user('<command-name>/clear</command-name>'),
    user('ignored meta', { isMeta: true }),
    user('ignored subagent', { isSidechain: true }),
  ]);
  session('s2', '2026-11-12T09:00:00Z', [user('fix the failing test'), assistant, user([{ type: 'text', text: "that's wrong, the test is right" }])]);
  session('s3', '2026-11-14T09:00:00Z', [user('rename the helper'), assistant]);
  session('old', '2026-09-01T09:00:00Z', [user('no, not that')]);
  write(path.join(dir, 'broken.jsonl'), ['not json']);
  return home;
}

// Copilot Chat history for `repo`: both stores, plus another project's workspace.
export function copilotHome(repo, home = emptyHome(), userDir = path.join('.config', 'Code', 'User')) {
  const storage = path.join(home, userDir, 'workspaceStorage');
  const mine = path.join(storage, 'aaa111');
  write(path.join(mine, 'workspace.json'), [{ folder: pathToFileURL(path.resolve(repo)).href }]);
  write(path.join(mine, 'GitHub.copilot-chat', 'transcripts', 'c1.jsonl'), [
    { type: 'session.start', timestamp: '2026-11-11T10:00:00Z', data: {} },
    { type: 'user.message', timestamp: '2026-11-11T10:00:01Z', data: { content: 'add paging to the list' } },
    { type: 'tool.execution_complete', timestamp: '2026-11-11T10:00:02Z', data: { success: false, error: 'Applying patch failed: context mismatch in list.js' } },
    { type: 'user.message', timestamp: '2026-11-11T10:00:03Z', data: { content: "don't touch the API layer" } },
    { type: 'assistant.message', timestamp: '2026-11-11T10:00:04Z', data: { content: 'done' } },
  ]);
  // Same chat also present in the older store: must not be counted twice.
  write(path.join(mine, 'chatSessions', 'c1.json'), [{ creationDate: Date.parse('2026-11-11T10:00:00Z'), requests: [{ requestId: 'r1', message: { text: 'add paging to the list' }, response: [] }] }]);
  write(path.join(mine, 'chatSessions', 'c2.json'), [{ creationDate: Date.parse('2026-11-13T10:00:00Z'), requests: [
    { requestId: 'r1', message: { text: 'write the changelog' }, response: [{ value: 'ok' }] },
    { requestId: 'r2', message: 'no, shorter', response: [] },
  ] }]);
  write(path.join(mine, 'chatSessions', 'c3.jsonl'), [
    { kind: 0, v: { creationDate: Date.parse('2026-11-15T10:00:00Z'), requests: [] } },
    { kind: 2, k: ['requests'], v: [{ requestId: 'r1', message: { text: 'bump the version' }, response: [] }] },
    { kind: 1, k: ['requests', 0, 'response'], v: [{ value: 'done' }] },
    { kind: 2, k: ['requests'], v: [{ requestId: 'r1', message: { text: 'bump the version' }, response: [] }] },
  ]);
  const other = path.join(storage, 'bbb222');
  write(path.join(other, 'workspace.json'), [{ folder: 'file:///somewhere/else' }]);
  write(path.join(other, 'chatSessions', 'x.json'), [{ requests: [{ requestId: 'r1', message: { text: 'other project' }, response: [] }] }]);
  write(path.join(storage, 'ccc333', 'workspace.json'), [{ folder: 'vscode-remote://ssh-remote+box/home/me/app' }]);
  return home;
}


// The JSON Schema name for a value's type.
function typeOf(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return Number.isInteger(value) ? 'integer' : typeof value;
}

const typeMatches = (expected, type) => !expected || expected === type || (expected === 'number' && type === 'integer');

// The checks on the value itself: const, enum, pattern and minimum.
function valueErrors(value, schema, where) {
  const errors = [];
  if ('const' in schema && value !== schema.const) errors.push(`${where}: expected ${schema.const}`);
  if (schema.enum && !schema.enum.includes(value)) errors.push(`${where}: ${JSON.stringify(value)} is not one of ${schema.enum.join(', ')}`);
  if (schema.pattern && !new RegExp(schema.pattern).test(value)) errors.push(`${where}: does not match ${schema.pattern}`);
  if (schema.minimum !== undefined && value < schema.minimum) errors.push(`${where}: below ${schema.minimum}`);
  return errors;
}

// The checks on what the value contains: required keys, properties and array items.
function childErrors(value, schema, root, where) {
  const errors = [];
  for (const key of schema.required ?? []) if (!(key in value)) errors.push(`${where}: missing ${key}`);
  for (const [key, sub] of Object.entries(schema.properties ?? {})) if (value && key in value) errors.push(...validate(value[key], sub, root, `${where}.${key}`));
  if (schema.items && Array.isArray(value)) value.forEach((item, i) => errors.push(...validate(item, schema.items, root, `${where}[${i}]`)));
  return errors;
}

// Enough of JSON Schema to check the files this project publishes: the
// keywords its schema files use. Returns a list of problems, empty when valid.
export function validate(value, schema, root = schema, where = '$') {
  if (schema.$ref) return validate(value, root.$defs[schema.$ref.split('/').pop()], root, where);
  if (schema.anyOf) {
    const attempts = schema.anyOf.map((s) => validate(value, s, root, where));
    return attempts.some((errors) => !errors.length) ? [] : [`${where}: matches none of the allowed shapes`];
  }
  const type = typeOf(value);
  if (!typeMatches(schema.type, type)) return [`${where}: expected ${schema.type}, got ${type}`];
  return [...valueErrors(value, schema, where), ...childErrors(value, schema, root, where)];
}
