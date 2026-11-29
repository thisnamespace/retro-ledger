// How the skill gets better for one repository: it remembers what the user
// decided, draws lessons from its own verdicts, and offers playbook entries
// only where the repository's evidence matches.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  add, check, resolve, decline, lessons, status, evidence, loadLedger, loadPlaybook, playbookCandidates, PLAYBOOK_SHELF_LIFE_DAYS,
} from '../skills/retro-ledger/scripts/ledger.mjs';
import { at, history, ctxFor, claudeHome, validate } from './helpers.mjs';

const read = (name) => JSON.parse(fs.readFileSync(fileURLToPath(new URL(`../skills/retro-ledger/${name}`, import.meta.url)), 'utf8'));
const LEDGER_SCHEMA = read('ledger.schema.json');
const PLAYBOOK_SCHEMA = read('playbook.schema.json');
const october = [at('2026-10-01'), at('2026-11-01')];
const rule = { file: 'CLAUDE.md', summary: 'A rule' };

// A context that reads a playbook written for the test.
function withPlaybook(entries, repo = history()) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'retro-ledger-pb-')), 'playbook.json');
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries }));
  return { ...ctxFor(repo), playbook: file };
}
const entry = (over = {}) => ({
  id: 'typo-fixups', title: 'Typo fix-ups', match: { type: 'commit-message', pattern: 'typo' }, minCount: 3,
  fix: { kind: 'check', summary: 'Add a spell check' }, source: { title: 'Example', url: 'https://example.com/a' },
  evidence: 'documentation', added: '2026-10-01', reviewed: '2026-10-20', ...over,
});

test('a declined proposal is recorded with its reason and shows up everywhere a reader looks', () => {
  const repo = history();
  const ctx = ctxFor(repo);
  const declined = decline(ctx, at('2026-11-29'), { friction: 'Test runs are slow', summary: 'Run only the tests for changed files', reason: 'Missed regressions before', kind: 'instruction', file: 'CLAUDE.md' });
  assert.deepEqual(declined, {
    id: 'D-001', date: '2026-11-29', friction: 'Test runs are slow',
    proposal: { summary: 'Run only the tests for changed files', file: 'CLAUDE.md', kind: 'instruction' }, reason: 'Missed regressions before',
  });
  decline(ctx, at('2026-11-29'), { friction: 'Long files', summary: 'Split modules over 300 lines' });
  assert.deepEqual(loadLedger(repo).declined.map((d) => d.id), ['D-001', 'D-002']);
  assert.deepEqual(validate(loadLedger(repo), LEDGER_SCHEMA), []);

  const learned = lessons(ctx);
  assert.equal(learned.declined.length, 2);
  assert.deepEqual(learned.declined[0], { id: 'D-001', date: '2026-11-29', friction: 'Test runs are slow', summary: 'Run only the tests for changed files', kind: 'instruction', reason: 'Missed regressions before', playbook: null });
  assert.equal(learned.byKind.instruction.declined, 1);
  assert.match(learned.guidance.at(-1), /Do not propose again anything listed under "declined"/);
  assert.equal(status(ctx, at('2026-11-29')).summary.declined, 2);
  assert.equal(evidence(ctx, at('2026-11-01'), at('2026-11-30')).lessons.declined.length, 2);

  assert.throws(() => decline(ctx, at('2026-11-29'), { friction: 'x' }), /required/);
  assert.throws(() => decline(ctx, at('2026-11-29'), { friction: 'x', summary: 'y', kind: 'vibes' }), /--kind must be one of/);
});

test('reasons are held to the same rule as everything else: no text copied from a session', () => {
  const repo = history();
  const ctx = ctxFor(repo, claudeHome(repo));
  assert.throws(() => decline(ctx, at('2026-11-29'), { friction: 'Rebuilt a component', summary: 'Reuse components', reason: 'They said: no, use the existing Input component' }), /own words/);
  add(ctx, at('2026-11-01'), { ...rule, friction: 'Rebuilt a component', signal: 'manual' });
  assert.throws(() => resolve(ctx, 'R-001', 'removed', { today: at('2026-11-29'), reason: 'no, use the existing Input component' }), /own words/);
  assert.equal(loadLedger(repo).entries[0].status, 'active');
});

test('lessons count what helped and what did not by kind, and only advise once there is enough to go on', () => {
  const repo = history();
  const ctx = ctxFor(repo);
  // "typo" fix-ups fell from 4 of 13 commits to 1 of 12; "feat" commits stayed level.
  for (let i = 0; i < 3; i++) add(ctx, at('2026-11-01'), { ...rule, friction: `Typos ${i}`, signal: 'commit-message', pattern: 'typo', kind: 'check' });
  for (let i = 0; i < 2; i++) add(ctx, at('2026-11-01'), { ...rule, friction: `Scope ${i}`, signal: 'commit-message', pattern: '^feat', kind: 'instruction' });
  add(ctx, at('2026-11-01'), { ...rule, friction: 'No kind given', signal: 'commit-message', pattern: '^feat' });
  assert.deepEqual(lessons(ctx).guidance, []); // nothing scored yet

  check(ctx, at('2026-11-29'));
  let learned = lessons(ctx);
  assert.deepEqual(learned.byKind.check, { recorded: 3, helped: 3, noEffect: 0, kept: 0, removed: 0, declined: 0 });
  assert.deepEqual(learned.byKind.instruction, { recorded: 2, helped: 0, noEffect: 2, kept: 0, removed: 0, declined: 0 });
  assert.equal(learned.byKind.unspecified.noEffect, 1);
  assert.deepEqual(learned.guidance, ['Changes of kind "check" have helped 3 of 3 times here. Prefer them.']); // two instructions are too few

  add(ctx, at('2026-11-01'), { ...rule, friction: 'Scope 2', signal: 'commit-message', pattern: '^feat', kind: 'instruction' });
  check(ctx, at('2026-11-29'), { id: 'R-007' });
  resolve(ctx, 'R-004', 'removed', { today: at('2026-11-29'), reason: 'Made no difference' });
  resolve(ctx, 'R-001', 'kept', { today: at('2026-11-29') });
  learned = lessons(ctx);
  assert.deepEqual(learned.guidance, [
    'Changes of kind "check" have helped 3 of 3 times here. Prefer them.',
    'Changes of kind "instruction" have made no difference 3 of 3 times here. Propose one only on strong evidence.',
  ]);
  assert.deepEqual(learned.removed, [{ id: 'R-004', friction: 'Scope 0', summary: 'A rule', kind: 'instruction', reason: 'Made no difference' }]);
  assert.deepEqual([learned.byKind.check.kept, learned.byKind.instruction.removed], [1, 1]);
  assert.deepEqual(loadLedger(repo).entries[3].resolved, { date: '2026-11-29', reason: 'Made no difference' });
  assert.deepEqual(loadLedger(repo).entries[0].resolved, { date: '2026-11-29' });
  assert.deepEqual(validate(loadLedger(repo), LEDGER_SCHEMA), []);
});

test('lessons reads the ledger and changes nothing', () => {
  const repo = history();
  const ctx = ctxFor(repo);
  assert.deepEqual(lessons(ctx), { byKind: {}, declined: [], removed: [], guidance: [] });
  assert.equal(fs.existsSync(path.join(repo, '.retro')), false);
  add(ctx, at('2026-11-01'), { ...rule, friction: 'x', signal: 'manual', kind: 'other' });
  const before = fs.readFileSync(path.join(repo, '.retro', 'ledger.json'), 'utf8');
  lessons(ctx);
  assert.equal(fs.readFileSync(path.join(repo, '.retro', 'ledger.json'), 'utf8'), before);
});

test('the playbook that ships with the skill is well formed', () => {
  const playbook = read('playbook.json');
  assert.deepEqual(validate(playbook, PLAYBOOK_SCHEMA), []);
  const ids = playbook.entries.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length, 'duplicate playbook id');
  for (const e of playbook.entries) {
    for (const signal of [e.match, e.signal].filter(Boolean)) {
      if (['commit-message', 'transcript'].includes(signal.type)) assert.doesNotThrow(() => new RegExp(signal.pattern, 'i'), `${e.id}: pattern does not compile`);
    }
    assert.ok(e.reviewed >= e.added, `${e.id}: reviewed before it was added`);
    assert.ok(!Number.isNaN(Date.parse(e.added)) && !Number.isNaN(Date.parse(e.reviewed)), `${e.id}: bad date`);
  }
  assert.deepEqual(loadPlaybook().map((e) => e.id), ids);
});

test('the validator rejects a malformed playbook entry', () => {
  assert.ok(validate({ version: 1, entries: [entry({ source: { title: 'x', url: 'http://insecure.example' } })] }, PLAYBOOK_SCHEMA).length);
  assert.ok(validate({ version: 1, entries: [entry({ id: 'Has Spaces' })] }, PLAYBOOK_SCHEMA).length);
  assert.ok(validate({ version: 1, entries: [entry({ evidence: 'trust me' })] }, PLAYBOOK_SCHEMA).length);
  const { source, ...unsourced } = entry();
  assert.ok(validate({ version: 1, entries: [unsourced] }, PLAYBOOK_SCHEMA).length);
  assert.deepEqual(validate({ version: 1, entries: [entry()] }, PLAYBOOK_SCHEMA), []);
});

test('a playbook entry is offered only when this repository shows the friction', () => {
  const ctx = withPlaybook([entry(), entry({ id: 'never-happens', match: { type: 'commit-message', pattern: 'kubernetes' } }), entry({ id: 'too-rare', minCount: 9 })]);
  const { candidates, expired } = playbookCandidates(ctx, ...october, at('2026-11-01'));
  assert.equal(expired, 0);
  assert.deepEqual(candidates.map((c) => c.id), ['typo-fixups']);
  assert.deepEqual(candidates[0].matched, { count: 4, total: 13, unit: 'commits' });
  assert.deepEqual(candidates[0].signal, { type: 'commit-message', pattern: 'typo' }); // falls back to the match
  assert.deepEqual(candidates[0].source, { title: 'Example', url: 'https://example.com/a' });
  assert.equal(candidates[0].fix.kind, 'check');
});

test('an entry nobody has reviewed for six months is no longer offered', () => {
  const ctx = withPlaybook([entry()]);
  const fresh = new Date(+at('2026-10-20') + PLAYBOOK_SHELF_LIFE_DAYS * 86_400_000);
  const stale = new Date(+fresh + 86_400_000);
  // Same evidence, later "today": the only thing that changes is the entry's age.
  assert.equal(playbookCandidates(ctx, ...october, fresh).candidates.length, 1);
  assert.deepEqual(playbookCandidates(ctx, ...october, stale), { candidates: [], expired: 1 });
});

test('an entry already adopted or declined here is not offered again', () => {
  const adopted = withPlaybook([entry()]);
  add(adopted, at('2026-11-01'), { ...rule, friction: 'Typos', signal: 'commit-message', pattern: 'typo', kind: 'check', playbook: 'typo-fixups' });
  assert.equal(loadLedger(adopted.repo).entries[0].playbook, 'typo-fixups');
  assert.deepEqual(playbookCandidates(adopted, ...october, at('2026-11-01')).candidates, []);

  const refused = withPlaybook([entry()]);
  decline(refused, at('2026-11-01'), { friction: 'Typos', summary: 'Add a spell check', reason: 'Not worth a CI step', playbook: 'typo-fixups' });
  assert.deepEqual(playbookCandidates(refused, ...october, at('2026-11-01')).candidates, []);
  assert.equal(lessons(refused).declined[0].playbook, 'typo-fixups');
});

test('evidence carries lessons and playbook candidates, including from the shipped playbook', () => {
  const report = evidence(ctxFor(history()), ...october);
  assert.deepEqual(report.lessons, { byKind: {}, declined: [], removed: [], guidance: [] });
  assert.deepEqual(report.playbook.candidates.map((c) => c.id), ['mechanical-fixups-need-a-check']);
  assert.equal(report.playbook.candidates[0].source.url, 'https://www.aihero.dev/skills-retro');
  assert.equal(report.playbook.candidates[0].matched.count, 4);
});
