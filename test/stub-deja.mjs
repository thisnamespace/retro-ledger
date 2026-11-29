// A stand-in for the deja program. It answers `last` and `show` in the shape
// of deja's published JSON contract (schema version 2), and logs every call
// so tests can tell whether, and how, it was run.
import fs from 'node:fs';

const args = process.argv.slice(2);
if (process.env.STUB_DEJA_LOG) {
  fs.appendFileSync(process.env.STUB_DEJA_LOG, JSON.stringify({ args, offline: process.env.DEJA_OFFLINE, notice: process.env.DEJA_NO_UPDATE_NOTICE, tui: process.env.DEJA_TUI }) + '\n');
}
if (process.env.STUB_DEJA_FAIL) { console.error('index is locked'); process.exit(1); }

const project = args[args.indexOf('--project') + 1];
const sessions = [
  { harness: 'codex', id: 'd1', project, started: '2026-11-16T10:00:00Z', updated: '2026-11-16T10:20:00Z', tool_errors: 2 },
  // The same Claude Code session the built-in reader finds: must be counted once.
  { harness: 'claude', id: 's1', project, started: '2026-11-10T09:00:00Z', updated: '2026-11-10T09:05:00Z' },
  { harness: 'codex', id: 'sub1', project, started: '2026-11-17T10:00:00Z', updated: '2026-11-17T10:01:00Z', kind: 'subagent' },
  { harness: 'codex', id: 'x1', project: `other/${project}`, started: '2026-11-18T10:00:00Z', updated: '2026-11-18T10:01:00Z' },
];
const messages = {
  d1: [
    { role: 'user', text: 'migrate the config loader', time: '2026-11-16T10:00:00Z' },
    { role: 'assistant', text: 'done', time: '2026-11-16T10:01:00Z' },
    { role: 'user', text: "no, don't rename the env vars", time: '2026-11-16T10:02:00Z' },
  ],
  s1: [{ role: 'user', text: 'add a search box' }],
  sub1: [{ role: 'user', text: 'spawned by an agent' }],
  x1: [{ role: 'user', text: 'another project entirely' }],
};

const version = Number(process.env.STUB_DEJA_SCHEMA ?? 2);
if (args[0] === 'last') console.log(JSON.stringify({ schema_version: version, sessions }));
else if (args[0] === 'show') {
  const session = sessions.find((s) => s.id === args[1]);
  console.log(JSON.stringify({ schema_version: version, session: { ...session, messages: messages[args[1]] } }));
} else process.exit(2);
