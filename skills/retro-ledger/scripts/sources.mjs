// Session sources: one small reader per tool, all returning the same shape,
// so the rest of the skill never needs to know which tool wrote the history.
//
//   { source, id, start: Date, human: string[], errors: string[], interruptions, toolErrors }
//
// `human` holds what the person typed and `errors` the output of failed tool
// calls. Nothing here writes or sends anything.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const readLines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim());
const parse = (text) => { try { return JSON.parse(text); } catch { return null; } };
const list = (dir, test) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter(test).map((n) => path.join(dir, n)) : []);
const blank = (source, file) => ({ source, id: path.basename(file).replace(/\.jsonl?$/, ''), start: null, human: [], errors: [], interruptions: 0, toolErrors: 0 });
// Tool output arrives as a string, a list of text blocks, or an object with a message.
function asText(value) {
  if (typeof value === 'string') return value.trim();
  if (Array.isArray(value)) return value.map((b) => b?.text ?? '').join('\n').trim();
  return typeof value?.message === 'string' ? value.message.trim() : '';
}
// Text that opens with a tag such as <command-name> or <system-reminder> was
// written by the tool, not typed by the person. Those tags have a "-" or "_"
// in the name and no attributes, so pasted HTML such as <div class="x"> or
// <p> still counts as typed.
const TOOL_TAG = /^<[a-z]+[-_][\w-]*>/i;
const typed = (text) => typeof text === 'string' && text.trim() && !TOOL_TAG.test(text.trim());

// A user message's content is a string or a list of blocks; this always gives the list.
function contentBlocks(content) {
  if (typeof content === 'string') return [{ type: 'text', text: content }];
  return Array.isArray(content) ? content : [];
}

// One block of a Claude Code user message: a failed tool result, an interruption, or typed text.
function readClaudeBlock(session, block) {
  if (block.type === 'tool_result' && block.is_error) {
    session.toolErrors++;
    if (asText(block.content)) session.errors.push(asText(block.content));
  }
  if (block.type !== 'text' || !block.text) return;
  if (block.text.trim().startsWith('[Request interrupted')) session.interruptions++;
  else if (typed(block.text)) session.human.push(block.text.trim());
}

// ---- Claude Code -----------------------------------------------------------
// One folder of .jsonl transcripts per project under ~/.claude/projects, named
// after the project's absolute path with non-alphanumeric characters as "-".
const claudeCode = {
  id: 'claude-code',
  label: 'Claude Code',
  verified: 'fixtures',
  // Where it looks, whether or not anything is there. Shown by `disclosure`.
  probes: ({ repo, home, env }) => [path.join(env.CLAUDE_CONFIG_DIR ?? path.join(home, '.claude'), 'projects', path.resolve(repo).replace(/[^A-Za-z0-9]/g, '-'))],
  locate(ctx) {
    return this.probes(ctx).filter((d) => fs.existsSync(d));
  },
  // Why nothing was found. Counting the other project folders separates a
  // session that started in another directory and a machine with no history.
  // Their names are never shown, and nothing inside them is opened.
  whyMissing(ctx) {
    const own = this.probes(ctx)[0];
    const root = path.dirname(own);
    if (fs.existsSync(own)) return { note: `${own} holds no session files.` };
    if (!fs.existsSync(root)) return { note: `There is no ${root} folder, so Claude Code has kept no session history on this machine.` };
    const others = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).length;
    if (!others) return { listed: root, note: `${root} holds no project folders, so Claude Code has kept no session history on this machine.` };
    const folders = others === 1 ? '1 other project folder' : `${others} other project folders`;
    return { listed: root, note: `${root} holds ${folders} but none for this repository. Claude Code names each folder after the directory a session started in, so sessions started in a different directory are not read.` };
  },
  files: (dir) => list(dir, (n) => n.endsWith('.jsonl')),
  read(file) {
    const session = blank(this.id, file);
    for (const line of readLines(file)) {
      const entry = parse(line);
      if (!entry) continue;
      if (!session.start && entry.timestamp) session.start = new Date(entry.timestamp);
      if (entry.type !== 'user' || entry.isMeta || entry.isSidechain) continue;
      for (const block of contentBlocks(entry.message?.content)) readClaudeBlock(session, block);
    }
    return session;
  },
};

// ---- GitHub Copilot Chat in VS Code -----------------------------------------
// VS Code keeps chat per workspace under <user data>/User/workspaceStorage/<hash>/,
// and workspace.json in that folder names the project. Two stores exist:
//   GitHub.copilot-chat/transcripts/<id>.jsonl   one typed event per line (newer)
//   chatSessions/<id>.json or .jsonl             whole session, or a change log (older)
// The layout has changed more than once, so the readers accept several shapes
// and `setup` reports "unreadable" when files exist but no messages come out.
function userDataDirs({ home, env, platform }) {
  const editions = ['Code', 'Code - Insiders', 'VSCodium'];
  let base = env.XDG_CONFIG_HOME ?? path.join(home, '.config');
  if (platform === 'win32') base = env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
  else if (platform === 'darwin') base = path.join(home, 'Library', 'Application Support');
  return [...editions.map((e) => path.join(base, e, 'User')), path.join(home, '.vscode-server', 'data', 'User')];
}

function samePath(a, b, platform) {
  const norm = (p) => (platform === 'linux' ? path.resolve(p) : path.resolve(p).toLowerCase());
  return norm(a) === norm(b);
}

// Finds request-like objects anywhere in a parsed chatSessions file or log line.
function collectRequests(value, out = [], depth = 0) {
  if (!value || typeof value !== 'object' || depth > 8) return out;
  if (!Array.isArray(value) && 'message' in value && ('response' in value || 'requestId' in value || 'timestamp' in value)) out.push(value);
  for (const child of Array.isArray(value) ? value : Object.values(value)) collectRequests(child, out, depth + 1);
  return out;
}

// One event of the newer store: a message typed by the person, or a failed tool call.
function readTranscriptEvent(session, event) {
  const data = event.data ?? event;
  if (event.type === 'user.message') {
    const text = [data.content, data.text, data.message, data.prompt].find((v) => typeof v === 'string');
    if (typed(text)) session.human.push(text.trim());
  } else if (event.type === 'tool.execution_complete' && (data.success === false || data.error)) {
    session.toolErrors++;
    if (asText(data.error)) session.errors.push(asText(data.error));
  }
}

// The newer store: one typed event per line.
function readTranscript(session, file) {
  for (const line of readLines(file)) {
    const event = parse(line);
    if (!event) continue;
    if (!session.start && event.timestamp) session.start = new Date(event.timestamp);
    readTranscriptEvent(session, event);
  }
}

const creationDate = (doc) => doc?.creationDate || doc?.v?.creationDate;

// One request of the older store, counted once however many times the log repeats it.
function readChatRequest(session, request, seen) {
  const text = typeof request.message === 'string' ? request.message : request.message?.text;
  const key = request.requestId ?? text;
  if (!typed(text) || seen.has(key)) return;
  seen.add(key);
  session.human.push(text.trim());
  if (!session.start && request.timestamp) session.start = new Date(request.timestamp);
}

// The older store: a whole session as JSON, or a log of changes as JSON lines.
function readChatSessions(session, file) {
  const docs = file.endsWith('.jsonl') ? readLines(file).map(parse) : [parse(fs.readFileSync(file, 'utf8'))];
  const seen = new Set();
  for (const doc of docs) {
    if (!session.start && creationDate(doc)) session.start = new Date(creationDate(doc));
    for (const request of collectRequests(doc)) readChatRequest(session, request, seen);
  }
}

const copilotVsCode = {
  id: 'copilot-vscode',
  label: 'GitHub Copilot Chat (VS Code)',
  verified: 'no',
  // workspace.json holds only the project's folder; it is read to find this project's storage.
  probes: (ctx) => userDataDirs(ctx).map((user) => `${path.join(user, 'workspaceStorage', '*', 'workspace.json')} (to find this project's folder; nothing else in other projects' folders is opened)`),
  locate(ctx) {
    const found = [];
    for (const user of userDataDirs(ctx)) {
      for (const dir of list(path.join(user, 'workspaceStorage'), () => true)) {
        const workspace = parse(fs.existsSync(path.join(dir, 'workspace.json')) ? fs.readFileSync(path.join(dir, 'workspace.json'), 'utf8') : '');
        if (!workspace?.folder) continue;
        let folder;
        try { folder = fileURLToPath(workspace.folder); } catch { continue; } // remote workspaces
        if (samePath(folder, ctx.repo, ctx.platform)) found.push(dir);
      }
    }
    return found;
  },
  files(dir) {
    const transcripts = list(path.join(dir, 'GitHub.copilot-chat', 'transcripts'), (n) => n.endsWith('.jsonl'));
    const seen = new Set(transcripts.map((f) => path.basename(f, '.jsonl')));
    // A chat can be in both stores. Prefer the transcript.
    const older = list(path.join(dir, 'chatSessions'), (n) => /\.jsonl?$/.test(n)).filter((f) => !seen.has(path.basename(f).replace(/\.jsonl?$/, '')));
    return [...transcripts, ...older];
  },
  read(file) {
    const session = blank(this.id, file);
    if (file.includes(`${path.sep}transcripts${path.sep}`)) readTranscript(session, file);
    else readChatSessions(session, file);
    // Older files carry no date of their own; fall back to when the file last changed.
    if (!session.start && session.human.length) session.start = fs.statSync(file).mtime;
    return session;
  },
};

// ---- deja (optional, off until the user enables it) --------------------------
// deja is a separate open-source program that reads the session history of
// several dozen coding tools. If the user has installed it and enabled this
// source, it is asked for this project's sessions through its JSON output
// (schema version 2: `deja last --json` and `deja show --json`).
//
// It is opt-in because it is somebody else's program: it keeps its own index
// outside this repository, and by default checks for new releases online. It
// is run here with those checks switched off.
const deja = {
  id: 'deja',
  label: 'deja (history from many tools)',
  verified: 'no',
  optIn: true,
  about: 'A separate program you installed. It is only run if you enable this source. It keeps its own index outside this repository, and retro-ledger runs it with its online checks switched off (DEJA_OFFLINE=1). The guarantees about what retro-ledger reads and writes do not extend to deja itself.',
  probes: () => ['a program named "deja" on your PATH (its presence is checked; it is run only if you enable this source)'],
  // Looks for the program without running it.
  installed(ctx) {
    const [command] = ctx.deja;
    if (path.isAbsolute(command)) return fs.existsSync(command) ? command : null;
    for (const dir of (ctx.env.PATH ?? ctx.env.Path ?? '').split(path.delimiter).filter(Boolean)) {
      for (const ext of ['', '.exe', '.cmd']) if (fs.existsSync(path.join(dir, command + ext))) return path.join(dir, command + ext);
    }
    return null;
  },
  // Runs the path installed() found, so the operating system never looks the name up again.
  readAll(ctx, command = deja.installed(ctx)) {
    if (!command) throw new Error('deja was not found on the PATH');
    if (/\.(cmd|bat)$/i.test(command)) throw new Error(`${path.basename(command)} is a batch file, which retro-ledger does not run`);
    const [, ...prefix] = ctx.deja;
    const run = (args, timeout) => JSON.parse(execFileSync(command, [...prefix, ...args], {
      encoding: 'utf8', timeout, maxBuffer: 1 << 26, stdio: ['ignore', 'pipe', 'ignore'],
      env: { ...ctx.env, DEJA_OFFLINE: '1', DEJA_NO_UPDATE_NOTICE: '1', DEJA_TUI: '0' },
    }));
    // deja names a project by the last two segments of its folder, joined with "/".
    const project = path.resolve(ctx.repo).split(path.sep).filter(Boolean).slice(-2).join('/');
    const listed = run(['last', '200', '--json', '--project', project], 120_000);
    if (listed.schema_version !== 2) throw new Error(`deja answered with schema version ${listed.schema_version}; this reader understands 2`);
    return (listed.sessions ?? [])
      .filter((meta) => meta.project === project && !meta.kind) // `kind` marks sessions no person typed
      .map((meta) => {
        const shown = run(['show', meta.id, '--harness', meta.harness, '--json'], 30_000);
        const human = (shown.session?.messages ?? []).filter((m) => m.role === 'user' && typed(m.text)).map((m) => m.text.trim());
        return { source: `deja:${meta.harness}`, id: meta.id, start: meta.started ? new Date(meta.started) : null, human, errors: [], interruptions: 0, toolErrors: meta.tool_errors ?? 0 };
      });
  },
};

// ---- GitHub Copilot CLI -----------------------------------------------------
// One folder per session under <Copilot CLI home>/session-state/, each holding
// events.jsonl: one typed event per line, the first a session.start that names
// the folder the session began in. The home is ~/.copilot unless COPILOT_HOME
// moves it, as GitHub's "GitHub Copilot CLI configuration directory" reference
// says. An empty or relative COPILOT_HOME is ignored, so the working folder is
// never searched. Checked against one real file from Copilot CLI 1.0.126.
function copilotCliHome({ home, env }) {
  const moved = env.COPILOT_HOME;
  return typeof moved === 'string' && moved && path.isAbsolute(moved) ? moved : path.join(home, '.copilot');
}

// The first line of a regular file, read one byte at a time so that no byte
// after its newline is read. A link, FIFO or socket gives null and is not
// opened. Gives up after 64 KiB; the line in the real file is 867 bytes.
function firstLine(file) {
  if (!fs.lstatSync(file).isFile()) return null;
  const fd = fs.openSync(file, 'r');
  try {
    const line = Buffer.alloc(64 * 1024);
    let n = 0;
    while (n < line.length && fs.readSync(fd, line, n, 1, n) === 1 && line[n] !== 10) n++; // 10 is "\n"
    return line.subarray(0, n).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

// One event: the start time, a message the person typed, an Esc press during a
// turn, or a failed tool call. transformedContent wraps the typed text in text
// the tool adds, so only content is read. Leaving the session logs a second
// abort, with reason user_abort, which is not an interruption.
function readCopilotCliEvent(session, event) {
  const data = event.data ?? {};
  if (event.type === 'session.start' && typeof data.startTime === 'string') session.start = new Date(data.startTime);
  else if (event.type === 'user.message' && typed(data.content)) session.human.push(data.content.trim());
  else if (event.type === 'abort' && data.reason === 'user_initiated') session.interruptions++;
  else if (event.type === 'tool.execution_complete' && data.success === false) {
    session.toolErrors++;
    if (typeof data.result?.content === 'string' && data.result.content.trim()) session.errors.push(data.result.content.trim());
  }
}

const copilotCli = {
  id: 'copilot-cli',
  label: 'GitHub Copilot CLI',
  verified: 'fixtures',
  probes: (ctx) => [`${path.join(copilotCliHome(ctx), 'session-state', '*', 'events.jsonl')} (the first line of each, to find this repository's sessions; other sessions are read no further than the end of that line)`],
  // A session belongs here when the folder its first line names, the git root
  // or else the working folder, is this repository. Only an absolute path counts,
  // since an empty or relative one would resolve to the folder the command runs in.
  locate(ctx) {
    const root = path.join(copilotCliHome(ctx), 'session-state');
    let entries;
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return []; } // missing, not a folder or not readable
    return entries.filter((d) => d.isDirectory()).map((d) => path.join(root, d.name)).filter((dir) => {
      let first;
      try { first = parse(firstLine(path.join(dir, 'events.jsonl'))); } catch { return false; }
      const named = first?.type === 'session.start' ? first.data?.context ?? {} : {};
      const folder = [named.gitRoot, named.cwd].find((f) => typeof f === 'string' && path.isAbsolute(f));
      return folder !== undefined && samePath(folder, ctx.repo, ctx.platform);
    });
  },
  files: (dir) => [path.join(dir, 'events.jsonl')],
  read(file) {
    // Every file is named events.jsonl, so the session's id is its folder's name.
    const session = { ...blank(this.id, file), id: path.basename(path.dirname(file)) };
    for (const line of readLines(file)) {
      const event = parse(line);
      if (event) readCopilotCliEvent(session, event);
    }
    return session;
  },
};

export const SOURCES = [claudeCode, copilotVsCode, deja, copilotCli];

export function context(repo, overrides = {}) {
  return {
    repo: path.resolve(repo),
    home: overrides.home ?? process.env.RETRO_LEDGER_HOME ?? os.homedir(),
    env: overrides.env ?? process.env,
    platform: overrides.platform ?? process.platform,
    deja: overrides.deja ?? ['deja'], // the command to run; tests substitute a stand-in
  };
}

// Looks for every known source and tries to read the ones in use.
// prefs = { disabled: [ids switched off], enabled: [opt-in ids switched on] }
export function detect(ctx, prefs = {}) {
  const none = { locations: [], files: 0, sessions: [] };
  return SOURCES.map((source) => {
    const on = source.optIn ? (prefs.enabled ?? []).includes(source.id) : !(prefs.disabled ?? []).includes(source.id);
    const base = { id: source.id, label: source.label, verified: source.verified, enabled: on, ...(source.optIn ? { optIn: true, about: source.about } : {}) };
    if (source.optIn) {
      const program = source.installed(ctx);
      if (!program) return { ...base, status: 'not-found', ...none };
      if (!on) return { ...base, status: 'available', ...none, locations: [program] }; // found, never run
      try {
        const sessions = source.readAll(ctx, program);
        return { ...base, status: 'ready', locations: [program], files: sessions.length, messages: sessions.reduce((n, s) => n + s.human.length, 0), sessions };
      } catch (error) {
        return { ...base, status: 'unreadable', ...none, locations: [program], problem: String(error.message).split('\n')[0].slice(0, 200) };
      }
    }
    if (!on) return { ...base, status: 'off', ...none }; // switched off: not even looked for
    const locations = source.locate(ctx);
    const files = locations.flatMap((dir) => source.files(dir));
    if (!files.length) return { ...base, status: 'not-found', ...none, locations, ...(source.whyMissing ? source.whyMissing(ctx) : {}) };
    // A file that gives neither a start time nor a message is not a session.
    const sessions = files.map((file) => { try { return source.read(file); } catch { return null; } })
      .filter((x) => x && (x.human.length || x.start));
    const messages = sessions.reduce((n, s) => n + s.human.length, 0);
    return { ...base, status: messages ? 'ready' : 'unreadable', locations, files: files.length, messages, sessions };
  });
}

// Every session from every source in use that started in the window. A session
// reported by two sources is counted once, from whichever is listed first.
// `detected` lets a caller that already ran detect() reuse what it read.
export function readSessions(ctx, from, to, prefs = {}, detected = detect(ctx, prefs)) {
  const seen = new Set();
  const sessions = detected.filter((d) => d.enabled && d.status === 'ready').flatMap((d) => d.sessions)
    .filter((s) => s.start && s.start >= from && s.start <= to && !seen.has(s.id) && seen.add(s.id));
  return { detected, sessions };
}

export const probes = (ctx) => SOURCES.flatMap((source) => source.probes(ctx));

export const summarise = (detected) => detected.map(({ sessions, ...rest }) => ({ ...rest, sessions: sessions.length }));
