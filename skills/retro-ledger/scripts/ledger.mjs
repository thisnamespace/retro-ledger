#!/usr/bin/env node
// retro-ledger: records each change adopted after a retro together with a
// measurable signal, then checks later whether the signal moved.
// Node 18+, no dependencies. Reads git history plus whatever agent session
// history sources.mjs can find on this machine.
//
// What this program does, in full (test/privacy.test.mjs enforces each line):
//   network   none. No network module is imported and nothing is fetched.
//   runs      one program, `git log`, which only reads. A second, `deja`, is
//             run only if the user installed it and enabled that source.
//   reads     this repository's git history, .retro/, the files named in the
//             ledger (to find each rule's line), the playbook shipped beside
//             this script, and the session history
//             folders that `disclosure` lists. To find those it also reads
//             the workspace.json index files in VS Code's storage.
//   writes    four files, all inside .retro/ in this repository. One is an
//             append-only audit log of every command that changed something
//             or printed session text.
//   stores    counts, the agent's own description of each change, and the
//             user's decisions with their reasons. Never the text of a session.
//   prints    counts, commit subjects and file names. Text from sessions is
//             printed only for the options the user has switched on with
//             `setup --share`, and every option is off to begin with.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SOURCES, context, detect, probes, readSessions, summarise } from './sources.mjs';

const DAY = 86_400_000;
const PLAYBOOK = fileURLToPath(new URL('../playbook.json', import.meta.url));
// A playbook entry nobody has reviewed for this long is no longer suggested.
export const PLAYBOOK_SHELF_LIFE_DAYS = 183;
export const KINDS = ['instruction', 'check', 'removal', 'other'];
const MIN_COMMITS = 10; // fewer than this after a change is too little to judge
const MIN_SESSIONS = 5;

// Default pattern for commits that clean up after an earlier one.
export const FIXUP = /^(fixup!|squash!)|\b(oops|typo|forgot|fix (lint|build|tests?|ci|types?)|try again|actually fix)\b/i;
// Human messages that usually mean the agent went the wrong way.
export const CORRECTION = /^(no[,.! ]|nope\b|stop\b|wait\b|undo\b|revert\b|that'?s (wrong|not)|not what|i (said|told|asked)|don'?t\b|why did you)/i;

export function globToRegExp(glob) {
  const body = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${body}$`);
}

const touches = (commit, pathRe) => !pathRe || commit.files.some((f) => pathRe.test(f));

export function gitCommits(repo, from, to) {
  const out = execFileSync(
    'git',
    ['-C', repo, 'log', '--no-merges', `--since=${from.toISOString()}`, `--until=${to.toISOString()}`,
      '--name-only', '--pretty=format:%x1e%H%x1f%cI%x1f%s%x1f%b%x1d'],
    { encoding: 'utf8', maxBuffer: 1 << 28 }
  );
  return out.split('\x1e').slice(1).map((record) => {
    const [head, files = ''] = record.split('\x1d');
    const [hash, date, subject, body = ''] = head.split('\x1f');
    return { hash, date: new Date(date), subject, body, files: files.split('\n').map((s) => s.trim()).filter(Boolean) };
  }).reverse(); // oldest first
}

export const isRevert = (c) => /^Revert\b/i.test(c.subject) || /This reverts commit/.test(c.body);

// Commits that touch a file again within `hours` of an earlier commit to it.
export function followUps(commits, hours, pathRe) {
  const last = new Map();
  const hits = [];
  for (const c of commits) {
    const files = c.files.filter((f) => !pathRe || pathRe.test(f));
    const again = files.filter((f) => last.has(f) && c.date - last.get(f) <= hours * 3_600_000);
    if (again.length) hits.push({ commit: c, files: again });
    for (const f of files) last.set(f, c.date);
  }
  return hits;
}

// Returns { count, total, unit }. The rate that gets compared is count / total.
export function measure(signal, from, to, ctx) {
  const pathRe = signal.path ? globToRegExp(signal.path) : null;
  if (signal.type === 'transcript') {
    const { sessions } = readSessions(ctx.sources, from, to, loadLocal(ctx.repo));
    const re = new RegExp(signal.pattern, 'i');
    return { count: sessions.filter((s) => s.human.some((m) => re.test(m))).length, total: sessions.length, unit: 'sessions' };
  }
  const commits = gitCommits(ctx.repo, from, to);
  const scoped = commits.filter((c) => touches(c, pathRe));
  let count;
  if (signal.type === 'revert') count = scoped.filter(isRevert).length;
  else if (signal.type === 'commit-message') count = scoped.filter((c) => new RegExp(signal.pattern, 'i').test(c.subject)).length;
  else if (signal.type === 'rework') count = followUps(commits, signal.hours ?? 24, pathRe).length;
  else throw new Error(`Unknown signal type: ${signal.type}`);
  return { count, total: scoped.length, unit: 'commits' };
}

// A before/after comparison, not a controlled test: other things changed too.
export function verdict(signal, baseline, after) {
  if (signal.type === 'manual') return { verdict: 'manual', why: 'No measurable signal was recorded. Ask the user whether it helped.' };
  if (baseline.count === 0) return { verdict: 'untestable', why: 'The problem never showed up in the baseline window, so there is nothing to compare against.' };
  const min = after.unit === 'sessions' ? MIN_SESSIONS : MIN_COMMITS;
  if (after.total < min) return { verdict: 'too-early', why: `Only ${after.total} ${after.unit} since the change; need ${min}.` };
  const before = baseline.count / baseline.total;
  const now = after.count / after.total;
  const confidence = baseline.count < 3 ? 'low' : 'medium';
  const pct = (r) => `${Math.round(r * 100)}%`;
  const why = `${baseline.count} of ${baseline.total} ${baseline.unit} before (${pct(before)}), ${after.count} of ${after.total} after (${pct(now)}).`;
  if (now <= before * 0.5) return { verdict: 'helped', confidence, why };
  if (now >= before * 0.9) return { verdict: 'no-effect', confidence, why };
  return { verdict: 'inconclusive', confidence, why };
}

const ledgerPath = (repo) => path.join(repo, '.retro', 'ledger.json');
export function loadLedger(repo) {
  const file = ledgerPath(repo);
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : { version: 1, entries: [] };
}
function saveLedger(repo, ledger) {
  fs.mkdirSync(path.dirname(ledgerPath(repo)), { recursive: true });
  fs.writeFileSync(ledgerPath(repo), JSON.stringify(ledger, null, 2) + '\n');
}
const day = (d) => d.toISOString().slice(0, 10);

// Per-machine settings. Kept out of git by .retro/.gitignore, because which
// tools are installed differs from one person's computer to the next.
const localPath = (repo) => path.join(repo, '.retro', 'local.json');
export function loadLocal(repo) {
  const saved = fs.existsSync(localPath(repo)) ? JSON.parse(fs.readFileSync(localPath(repo), 'utf8')) : {};
  const share = Object.fromEntries(Object.keys(OPTIONS).map((id) => [id, saved.share?.[id] === true]));
  return { disabled: saved.disabled ?? [], enabled: saved.enabled ?? [], share, offered: saved.offered === true };
}

// ---- Audit log ---------------------------------------------------------------
// One JSON line per command that changes something or prints session text, so
// the user can see afterwards what happened and what was shared. It records
// metadata only: commands, ids, counts and token estimates, never session text.
// It is written before a command's output is printed, so if it cannot be
// written, nothing is printed. Read-only commands are not logged.
const auditPath = (repo) => path.join(repo, '.retro', 'audit.jsonl');
const IGNORED = ['local.json', 'audit.jsonl']; // per machine, so kept out of git

function ensureIgnored(repo) {
  const file = path.join(repo, '.retro', '.gitignore');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  const missing = IGNORED.filter((name) => !lines.includes(name));
  if (missing.length) fs.writeFileSync(file, [...lines, ...missing].join('\n') + '\n');
}

// What the agent says it is, for example "Claude Code / claude-opus-5-5". The
// scripts cannot check this, so it is stored as reported.
export function checkAgent(agent) {
  if (agent === undefined) return undefined;
  if (typeof agent !== 'string' || !agent.trim() || agent.includes('\n') || agent.length > 120) {
    throw new Error('--agent must be a single line of at most 120 characters, such as "Claude Code / <model>"');
  }
  return agent.trim();
}

export function audit(ctx, today, command, details) {
  ensureIgnored(ctx.repo);
  const agent = checkAgent(ctx.agent);
  const line = { at: today.toISOString(), command, ...(agent ? { agent, agentVerified: false } : {}), details };
  fs.appendFileSync(auditPath(ctx.repo), JSON.stringify(line) + '\n');
}

// Reads the audit log. Read-only, and not itself logged.
export function log(ctx, { limit = 50, command } = {}) {
  const file = auditPath(ctx.repo);
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()) : [];
  let unreadableLines = 0;
  const all = lines.map((l) => { try { return JSON.parse(l); } catch { unreadableLines++; return null; } }).filter(Boolean);
  const entries = command ? all.filter((e) => e.command === command) : all;
  const runs = {};
  for (const e of all) runs[e.command] = (runs[e.command] ?? 0) + 1;
  const shared = all.filter((e) => e.command === 'evidence');
  const itemsShared = Object.fromEntries(Object.keys(OPTIONS).map((id) => [id, shared.reduce((n, e) => n + (typeof e.details?.shared?.[id] === 'number' ? e.details.shared[id] : 0), 0)]));
  return {
    file,
    total: entries.length,
    unreadableLines,
    totals: {
      runs,
      itemsShared,
      approxTokensOfSessionTextShared: shared.reduce((n, e) => n + (e.details?.approxTokensOfSessionText ?? 0), 0),
      approxTokensOfReports: shared.reduce((n, e) => n + (e.details?.approxTokens ?? 0), 0),
      since: all[0]?.at ?? null,
    },
    entries: entries.slice(-Math.max(1, Number(limit) || 50)),
  };
}

// Optional context. Each option prints text from past sessions for the agent,
// which makes its suggestions better informed. All are off until the user
// switches them on, because whatever is printed goes to the model enabled in
// the user's tool and counts towards their token usage.
export const OPTIONS = {
  corrections: {
    shares: 'What you typed when you redirected the agent, such as "no, use the existing component".',
    improves: 'The agent sees what it got wrong, not just how often.',
    limit: 20, chars: 160,
    pick: (sessions) => sessions.flatMap((s) => s.human.filter((m) => CORRECTION.test(m)).map((text) => ({ source: s.source, session: s.id, text }))),
  },
  requests: {
    shares: 'The first thing you asked for in each session.',
    improves: 'The agent knows what kind of work the friction happened in.',
    limit: 20, chars: 200,
    pick: (sessions) => sessions.filter((s) => s.human.length).map((s) => ({ source: s.source, session: s.id, text: s.human[0] })),
  },
  errors: {
    shares: 'The first lines of output from tool calls that failed. This can include file paths and fragments of code.',
    improves: 'The agent can spot the same command or tool failing again and again.',
    limit: 20, chars: 200,
    pick: (sessions) => sessions.flatMap((s) => s.errors.map((text) => ({ source: s.source, session: s.id, text }))),
  },
};
const tokens = (value) => Math.ceil(JSON.stringify(value).length / 4); // a rough rule of thumb, not a tokenizer
const excerpt = (id, sessions) => OPTIONS[id].pick(sessions).slice(0, OPTIONS[id].limit).map((item) => ({ ...item, text: redact(item.text.slice(0, OPTIONS[id].chars)) }));

// Best-effort removal of credentials and addresses from text before it is printed.
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(gh[pousr]_|github_pat_|sk-|xox[abprs]-|AKIA|npm_)[A-Za-z0-9_-]{12,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{4,}/g,
  /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g,
  /\b[A-Za-z0-9+/_-]{32,}={0,2}/g,
];
export const redact = (text) => SECRETS.reduce((out, re) => out.replace(re, '[redacted]'), text);

// A plain account of what the program touches on this machine, for the agent
// to show the user. Built from the same code paths the other commands use.
export function disclosure(ctx) {
  const local = loadLocal(ctx.repo);
  const found = summarise(detect(ctx.sources, local));
  return {
    network: 'None. The scripts import no network module and fetch nothing. A test fails if that changes.',
    runs: [
      'git log (read-only), on this repository',
      ...found.filter((x) => x.optIn && x.enabled).map((x) => `${x.locations[0] ?? x.id}, because you enabled the "${x.id}" source. ${x.about}`),
    ],
    reads: [
      `${ctx.sources.repo} (git history, through git log)`,
      `${path.join(ctx.sources.repo, '.retro')} (its own files)`,
      'Files in this repository that the ledger names, to find the line each rule is on',
      `${PLAYBOOK} (the playbook that ships with the skill)`,
      ...found.filter((x) => !x.optIn).flatMap((x) => x.locations.map((dir) => `${dir} (${x.label} sessions)`)),
    ],
    looksFor: probes(ctx.sources),
    writes: ['ledger.json', 'local.json', 'audit.jsonl', '.gitignore'].map((name) => path.join(ctx.sources.repo, '.retro', name)),
    stores: 'Counts, dates, the description of each change, and the user\'s decisions. Never the text of a session. local.json lists where session history was found, and audit.jsonl logs each command that changed something or printed session text, with counts and token estimates only. Both are ignored by git.',
    printsToTheAgent: [
      'Counts, commit subjects and file names.',
      ...Object.entries(OPTIONS).filter(([id]) => local.share[id]).map(([id, o]) => `${id}: ${o.shares} Up to ${o.limit} items of ${o.chars} characters, with credentials and addresses removed.`),
      ...(Object.values(local.share).some(Boolean) ? [] : ['No text from any session. Every sharing option is off.']),
    ],
    sharing: Object.fromEntries(Object.keys(OPTIONS).map((id) => [id, local.share[id] ? 'on' : 'off'])),
    note: 'Whatever is printed becomes part of the conversation with the AI agent running this skill. It goes to the model enabled in that tool and counts towards the user\'s token usage.',
  };
}

// Finds the session history on this machine, tries to read it, and remembers
// which sources the user switched off. Safe to run again at any time.
export function setup(ctx, today, { disable, enable, share, unshare } = {}) {
  const local = loadLocal(ctx.repo);
  const ids = (value) => {
    const names = value === 'all' ? Object.keys(OPTIONS) : value === 'none' || !value ? [] : String(value).split(',').map((x) => x.trim());
    for (const name of names) if (!OPTIONS[name]) throw new Error(`Unknown option "${name}". Choose from: ${Object.keys(OPTIONS).join(', ')}, all, none`);
    return names;
  };
  const sharing = share === 'none' ? Object.fromEntries(Object.keys(OPTIONS).map((id) => [id, false])) : { ...local.share };
  for (const id of ids(share)) sharing[id] = true;
  for (const id of ids(unshare)) sharing[id] = false;
  // Once the user has answered, with yes or no, they are not asked again.
  const offered = local.offered || share !== undefined || unshare !== undefined;
  const disabled = new Set(local.disabled);
  const enabled = new Set(local.enabled);
  // Built-in readers are on unless switched off. Opt-in sources are off unless switched on.
  const toggle = (value, on) => {
    for (const id of String(value ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
      const source = SOURCES.find((x) => x.id === id);
      if (!source) throw new Error(`Unknown source "${id}". Choose from: ${SOURCES.map((x) => x.id).join(', ')}`);
      if (source.optIn) enabled[on ? 'add' : 'delete'](id);
      else disabled[on ? 'delete' : 'add'](id);
    }
  };
  toggle(enable, true);
  toggle(disable, false);
  const prefs = { disabled: [...disabled], enabled: [...enabled] };
  const sources = summarise(detect(ctx.sources, prefs));
  // Every setting that changed, for the audit log.
  const firstRun = !fs.existsSync(localPath(ctx.repo));
  const changes = [
    ...Object.keys(OPTIONS).filter((id) => local.share[id] !== sharing[id]).map((id) => ({ setting: `share.${id}`, from: local.share[id], to: sharing[id] })),
    ...SOURCES.map((x) => x.id).flatMap((id) => {
      const was = local.enabled.includes(id) || (!SOURCES.find((x) => x.id === id).optIn && !local.disabled.includes(id));
      const now = enabled.has(id) || (!SOURCES.find((x) => x.id === id).optIn && !disabled.has(id));
      return was === now ? [] : [{ setting: `source.${id}`, from: was, to: now }];
    }),
  ];
  audit(ctx, today, 'setup', {
    firstRun,
    changes,
    using: sources.filter((x) => x.enabled && x.status === 'ready').map((x) => x.id),
    sources: sources.map(({ id, status, enabled: on }) => ({ id, status, enabled: on })),
    sharing: Object.fromEntries(Object.keys(OPTIONS).map((id) => [id, sharing[id]])),
  });
  fs.writeFileSync(localPath(ctx.repo), JSON.stringify({ checked: day(today), ...prefs, share: sharing, offered, sources }, null, 2) + '\n');
  const { sessions } = readSessions(ctx.sources, new Date(today - 14 * DAY), today, prefs);
  let commits = null;
  try { commits = gitCommits(ctx.repo, new Date(today - 30 * DAY), today).length; } catch { /* not a git repository */ }
  return {
    git: commits === null ? { status: 'not-found', note: 'Not a git repository. Git signals will not work.' } : { status: 'ready', commitsLast30Days: commits },
    sources,
    using: sources.filter((x) => x.enabled && x.status === 'ready').map((x) => x.id),
    options: Object.entries(OPTIONS).map(([id, o]) => ({
      id,
      on: sharing[id],
      shares: o.shares,
      improves: o.improves,
      // What switching it on would add to one retro: going by the last 14 days
      // of sessions (null when there are none to go by), and the ceiling set
      // by the caps on how many items are shared and how long each can be.
      approxTokensPerRetro: sessions.length ? tokens(excerpt(id, sessions)) : null,
      atMostTokens: Math.ceil((o.limit * (o.chars + 80)) / 4),
    })),
    offerOptions: !offered,
    optionsNote: 'Anything switched on is printed into this conversation, so it goes to the model enabled in the user\'s tool and uses some of their tokens. Token figures are rough estimates.',
    disclosure: disclosure(ctx),
  };
}

export function evidence(ctx, from, to) {
  const commits = gitCommits(ctx.repo, from, to);
  const brief = (c) => ({ hash: c.hash.slice(0, 7), date: day(c.date), subject: c.subject });
  const perFile = new Map();
  for (const c of commits) for (const f of c.files) perFile.set(f, (perFile.get(f) ?? 0) + 1);
  const reworkPerFile = new Map();
  for (const hit of followUps(commits, 24)) for (const f of hit.files) reworkPerFile.set(f, (reworkPerFile.get(f) ?? 0) + 1);
  const top = (map, key) => [...map].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([file, n]) => ({ file, [key]: n }));
  const local = loadLocal(ctx.repo);
  const { detected, sessions } = readSessions(ctx.sources, from, to, local);
  const corrections = OPTIONS.corrections.pick(sessions);
  const perSource = {};
  for (const c of corrections) perSource[c.source] = (perSource[c.source] ?? 0) + 1;
  const shared = Object.fromEntries(Object.keys(OPTIONS).map((id) => [id, local.share[id] ? excerpt(id, sessions) : 'off']));
  const ledger = loadLedger(ctx.repo);
  const report = {
    window: { from: day(from), to: day(to) },
    git: {
      commits: commits.length,
      reverts: commits.filter(isRevert).map(brief),
      fixups: commits.filter((c) => FIXUP.test(c.subject)).map(brief),
      reworkedWithin24h: top(reworkPerFile, 'followUps'),
      mostChanged: top(perFile, 'commits'),
    },
    sessions: {
      sources: summarise(detected).map(({ id, status, enabled, sessions: n }) => ({ id, status, enabled, sessionsFound: n })),
      inWindow: sessions.length,
      humanMessages: sessions.reduce((n, s) => n + s.human.length, 0),
      interruptions: sessions.reduce((n, s) => n + s.interruptions, 0),
      toolErrors: sessions.reduce((n, s) => n + s.toolErrors, 0),
      corrections: { count: corrections.length, bySource: perSource },
      // Text from sessions, only for the options the user has switched on.
      shared,
    },
    ledger: {
      active: ledger.entries.filter((e) => e.status === 'active').length,
      due: ledger.entries.filter((e) => e.status === 'active' && e.reviewAfter <= day(to)).map((e) => e.id),
    },
  };
  // How much of the user's token allowance reading this report costs, roughly.
  report.lessons = lessons(ctx);
  report.playbook = playbookCandidates(ctx, from, to, to);
  const fromSessions = Object.values(shared).filter((v) => v !== 'off');
  report.size = { approxTokens: tokens(report), ofWhichSessionText: fromSessions.length ? tokens(fromSessions) : 0 };
  audit(ctx, to, 'evidence', {
    window: report.window,
    sessionsRead: sessions.length,
    using: report.sessions.sources.filter((x) => x.enabled && x.status === 'ready').map((x) => x.id),
    // How many items of each kind of session text were printed, or "off".
    shared: Object.fromEntries(Object.entries(shared).map(([id, v]) => [id, v === 'off' ? 'off' : v.length])),
    approxTokens: report.size.approxTokens,
    approxTokensOfSessionText: report.size.ofWhichSessionText,
    playbookCandidates: report.playbook.candidates.map((c) => c.id),
  });
  return report;
}

// Where a recorded rule is now. Line numbers drift as a file is edited, so the
// ledger keeps a short piece of the rule's own text (the anchor) and the line
// is looked up fresh each time. `line` is null when the text is no longer there.
const insideRepo = (repo, file) => {
  const relative = path.relative(path.resolve(repo), path.resolve(repo, file));
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
};
export function locate(repo, change) {
  if (!change.anchor) return null;
  const file = path.resolve(repo, change.file);
  if (!insideRepo(repo, change.file) || !fs.existsSync(file) || !fs.statSync(file).isFile()) return { file: change.file, line: null };
  const index = fs.readFileSync(file, 'utf8').split('\n').findIndex((line) => line.includes(change.anchor));
  return { file: change.file, line: index === -1 ? null : index + 1 };
}

// The ledger is committed and shared, so it must not carry what someone typed.
function ownWords(ctx, today, ...texts) {
  const written = texts.filter(Boolean).join('\n').toLowerCase();
  const { sessions } = readSessions(ctx.sources, new Date(0), today, { enabled: loadLocal(ctx.repo).enabled });
  const quoted = sessions.flatMap((s) => [...s.human, ...s.errors]).find((m) => m.length >= 25 && written.includes(m.slice(0, 80).toLowerCase()));
  if (quoted) throw new Error('Describe it in your own words. The text contains something copied from a session, which the ledger never stores.');
}
const checkKind = (kind) => {
  if (kind !== undefined && !KINDS.includes(kind)) throw new Error(`--kind must be one of: ${KINDS.join(', ')}`);
  return kind;
};

export function add(ctx, today, opts) {
  const ledger = loadLedger(ctx.repo);
  const signal = { type: opts.signal };
  if (opts.pattern) signal.pattern = opts.pattern;
  if (opts.path) signal.path = opts.path;
  if (opts.hours) signal.hours = Number(opts.hours);
  if (['commit-message', 'transcript'].includes(signal.type) && !signal.pattern) throw new Error(`--pattern is required for ${signal.type}`);
  const baselineDays = Number(opts['baseline-days'] ?? 30);
  const baseline = signal.type === 'manual' ? null : measure(signal, new Date(today - baselineDays * DAY), today, ctx);
  const entry = {
    id: `R-${String(ledger.entries.length + 1).padStart(3, '0')}`,
    added: today.toISOString(),
    friction: opts.friction,
    change: { file: opts.file, summary: opts.summary, ...(opts.anchor ? { anchor: String(opts.anchor) } : {}), ...(checkKind(opts.kind) ? { kind: opts.kind } : {}) },
    ...(opts.playbook ? { playbook: String(opts.playbook) } : {}),
    signal,
    baseline: baseline && { days: baselineDays, ...baseline },
    reviewAfter: day(new Date(+today + Number(opts['review-days'] ?? 14) * DAY)),
    checks: [],
    status: 'active',
  };
  if (!entry.friction || !entry.change.file || !entry.change.summary) throw new Error('--friction, --file and --summary are required');
  if (!insideRepo(ctx.repo, entry.change.file)) throw new Error('--file must be a path inside this repository');
  if (entry.change.anchor !== undefined) {
    if (entry.change.anchor.includes('\n')) throw new Error('--anchor must be a single line');
    if (locate(ctx.repo, entry.change).line === null) throw new Error(`--anchor must be text that appears in ${entry.change.file}. Make the edit first, then record it.`);
  }
  ownWords(ctx, today, entry.friction, entry.change.summary);
  ledger.entries.push(entry);
  audit(ctx, today, 'add', { id: entry.id, file: entry.change.file, kind: entry.change.kind ?? null, signal: entry.signal.type, playbook: entry.playbook ?? null, baseline: entry.baseline && { count: entry.baseline.count, total: entry.baseline.total, unit: entry.baseline.unit } });
  saveLedger(ctx.repo, ledger);
  return entry;
}

export function check(ctx, today, { id, all } = {}) {
  const ledger = loadLedger(ctx.repo);
  const results = [];
  for (const entry of ledger.entries) {
    if (entry.status !== 'active') continue;
    if (id ? entry.id !== id : !all && entry.reviewAfter > day(today)) continue;
    const after = entry.signal.type === 'manual' ? null : measure(entry.signal, new Date(entry.added), today, ctx);
    const result = verdict(entry.signal, entry.baseline, after);
    entry.checks.push({ date: day(today), after, ...result });
    results.push({ id: entry.id, friction: entry.friction, change: entry.change, location: locate(ctx.repo, entry.change), ...result });
  }
  if (results.length) {
    audit(ctx, today, 'check', { results: results.map((r) => ({ id: r.id, verdict: r.verdict })) });
    saveLedger(ctx.repo, ledger);
  }
  return results;
}

// The whole ledger as it stands today, for a viewer such as an editor panel.
// Unlike `check`, this writes nothing: it can be called as often as you like.
export function status(ctx, today) {
  const ledger = loadLedger(ctx.repo);
  const entries = ledger.entries.map((entry) => {
    let current = null;
    if (entry.status === 'active') {
      try {
        const after = entry.signal.type === 'manual' ? null : measure(entry.signal, new Date(entry.added), today, ctx);
        current = { after, ...verdict(entry.signal, entry.baseline, after) };
      } catch (error) {
        current = { after: null, verdict: 'unavailable', why: String(error.message).split('\n')[0].slice(0, 200) };
      }
    }
    return {
      id: entry.id,
      status: entry.status,
      friction: entry.friction,
      change: entry.change,
      location: locate(ctx.repo, entry.change),
      signal: entry.signal,
      baseline: entry.baseline,
      added: entry.added,
      reviewAfter: entry.reviewAfter,
      due: entry.status === 'active' && entry.reviewAfter <= day(today),
      current, // what `check` would say today; null once an entry is kept or removed
      lastCheck: entry.checks.length ? entry.checks[entry.checks.length - 1] : null,
    };
  });
  const count = (test) => entries.filter(test).length;
  const byVerdict = {};
  for (const e of entries) if (e.current) byVerdict[e.current.verdict] = (byVerdict[e.current.verdict] ?? 0) + 1;
  return {
    version: ledger.version,
    asOf: day(today),
    summary: { total: entries.length, active: count((e) => e.status === 'active'), due: count((e) => e.due), kept: count((e) => e.status === 'kept'), removed: count((e) => e.status === 'removed'), declined: (ledger.declined ?? []).length, byVerdict },
    entries,
    declined: ledger.declined ?? [],
  };
}

export function resolve(ctx, id, status, { today = new Date(), reason } = {}) {
  if (!['kept', 'removed'].includes(status)) throw new Error('--status must be kept or removed');
  const ledger = loadLedger(ctx.repo);
  const entry = ledger.entries.find((e) => e.id === id);
  if (!entry) throw new Error(`No entry ${id}`);
  if (reason) ownWords(ctx, today, reason);
  entry.status = status;
  entry.resolved = { date: day(today), ...(reason ? { reason: String(reason) } : {}) };
  audit(ctx, today, 'resolve', { id, status, reasonGiven: Boolean(reason) });
  saveLedger(ctx.repo, ledger);
  return entry;
}

// Records a proposal the user turned down, so it is not suggested again and
// future proposals can take the reason into account.
export function decline(ctx, today, opts) {
  if (!opts.friction || !opts.summary) throw new Error('--friction and --summary are required');
  ownWords(ctx, today, opts.friction, opts.summary, opts.reason);
  const ledger = loadLedger(ctx.repo);
  ledger.declined ??= [];
  const entry = {
    id: `D-${String(ledger.declined.length + 1).padStart(3, '0')}`,
    date: day(today),
    friction: opts.friction,
    proposal: { summary: opts.summary, ...(opts.file ? { file: opts.file } : {}), ...(checkKind(opts.kind) ? { kind: opts.kind } : {}) },
    ...(opts.reason ? { reason: String(opts.reason) } : {}),
    ...(opts.playbook ? { playbook: String(opts.playbook) } : {}),
  };
  ledger.declined.push(entry);
  audit(ctx, today, 'decline', { id: entry.id, kind: entry.proposal.kind ?? null, playbook: entry.playbook ?? null, reasonGiven: Boolean(entry.reason) });
  saveLedger(ctx.repo, ledger);
  return entry;
}

// What this repository's own history of decisions says about what works here.
// Read-only. The agent reads it before proposing anything.
export function lessons(ctx) {
  const ledger = loadLedger(ctx.repo);
  const declined = ledger.declined ?? [];
  const byKind = {};
  const row = (kind) => (byKind[kind ?? 'unspecified'] ??= { recorded: 0, helped: 0, noEffect: 0, kept: 0, removed: 0, declined: 0 });
  for (const entry of ledger.entries) {
    const r = row(entry.change.kind);
    r.recorded++;
    // The latest verdict that actually compared before with after.
    const scored = [...entry.checks].reverse().find((c) => c.verdict === 'helped' || c.verdict === 'no-effect');
    if (scored) r[scored.verdict === 'helped' ? 'helped' : 'noEffect']++;
    if (entry.status === 'kept') r.kept++;
    if (entry.status === 'removed') r.removed++;
  }
  for (const d of declined) row(d.proposal.kind).declined++;
  const guidance = [];
  for (const [kind, r] of Object.entries(byKind)) {
    const scored = r.helped + r.noEffect;
    if (kind === 'unspecified' || scored < 3) continue; // too few to draw a lesson from
    if (r.helped * 3 >= scored * 2) guidance.push(`Changes of kind "${kind}" have helped ${r.helped} of ${scored} times here. Prefer them.`);
    if (r.noEffect * 3 >= scored * 2) guidance.push(`Changes of kind "${kind}" have made no difference ${r.noEffect} of ${scored} times here. Propose one only on strong evidence.`);
  }
  if (declined.length) guidance.push('Do not propose again anything listed under "declined" unless the evidence has clearly changed, and say so if you do.');
  return {
    byKind,
    declined: declined.map((d) => ({ id: d.id, date: d.date, friction: d.friction, summary: d.proposal.summary, kind: d.proposal.kind ?? null, reason: d.reason ?? null, playbook: d.playbook ?? null })),
    removed: ledger.entries.filter((e) => e.status === 'removed').map((e) => ({ id: e.id, friction: e.friction, summary: e.change.summary, kind: e.change.kind ?? null, reason: e.resolved?.reason ?? null })),
    guidance,
  };
}

// The playbook: known frictions with a usual fix, curated by the maintainers
// and shipped with the skill. It is read from disk, never fetched.
export function loadPlaybook(file = PLAYBOOK) {
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).entries ?? [] : [];
}

// Playbook entries whose friction shows up in this repository's own evidence.
// An entry is only ever a suggestion to test: once adopted it is scored like
// any other change. Stale, already tried and declined entries are left out.
export function playbookCandidates(ctx, from, to, today) {
  const ledger = loadLedger(ctx.repo);
  const used = new Set([...ledger.entries, ...(ledger.declined ?? [])].map((e) => e.playbook).filter(Boolean));
  const candidates = [];
  let expired = 0;
  for (const entry of loadPlaybook(ctx.playbook)) {
    if ((today - new Date(entry.reviewed)) / DAY > PLAYBOOK_SHELF_LIFE_DAYS) { expired++; continue; }
    if (used.has(entry.id)) continue;
    const matched = measure(entry.match, from, to, ctx);
    if (matched.count < (entry.minCount ?? 2)) continue;
    candidates.push({ id: entry.id, title: entry.title, matched, fix: entry.fix, signal: entry.signal ?? entry.match, tools: entry.tools ?? ['any'], source: entry.source, evidence: entry.evidence, reviewed: entry.reviewed });
  }
  return { candidates, expired };
}

function parseArgs(argv) {
  const opts = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (!argv[i].startsWith('--')) { opts._.push(argv[i]); continue; }
    const key = argv[i].slice(2);
    opts[key] = argv[i + 1] === undefined || argv[i + 1].startsWith('--') ? true : argv[++i];
  }
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const repo = opts.repo ?? '.';
  const ctx = { repo, sources: context(repo), agent: checkAgent(opts.agent) };
  const today = opts.today ? new Date(opts.today) : new Date();
  const command = opts._[0];
  let out;
  if (command === 'setup') out = setup(ctx, today, { disable: opts.disable, enable: opts.enable, share: opts.share, unshare: opts.unshare });
  else if (command === 'disclosure') out = disclosure(ctx);
  else if (command === 'evidence') out = evidence(ctx, new Date(today - Number(opts.days ?? 14) * DAY), today);
  else if (command === 'add') out = add(ctx, today, opts);
  else if (command === 'check') out = check(ctx, today, { id: opts.id, all: opts.all });
  else if (command === 'status') out = status(ctx, today);
  else if (command === 'resolve') out = resolve(ctx, opts.id, opts.status, { today, reason: opts.reason });
  else if (command === 'decline') out = decline(ctx, today, opts);
  else if (command === 'lessons') out = lessons(ctx);
  else if (command === 'list') out = loadLedger(repo).entries;
  else if (command === 'log') out = log(ctx, { limit: opts.limit, command: opts.command });
  else {
    console.error('Usage: ledger.mjs <setup|disclosure|evidence|add|decline|check|status|lessons|resolve|list|log> [--repo .] [--days 14] [--today YYYY-MM-DD]');
    process.exit(2);
  }
  console.log(JSON.stringify(out, null, 2));
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(`error: ${error.message}`); process.exit(1); }
}
