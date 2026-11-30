// The repository doubles as a Claude plugin marketplace. These tests catch the
// mistakes that `claude plugin validate` passes but an install would trip on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));

const marketplace = read('.claude-plugin/marketplace.json');
const plugin = read('.claude-plugin/plugin.json');
const entry = marketplace.plugins.find((p) => p.name === plugin.name);

test('the marketplace lists the plugin under its manifest name', () => {
  assert.ok(entry, `no marketplace entry named ${plugin.name}`);
});

test('the entry points at a folder that holds the skill', () => {
  assert.ok(!entry.source.includes('..'), 'source must stay inside the repository');
  const skill = path.join(ROOT, entry.source, 'skills', 'retro-ledger', 'SKILL.md');
  assert.ok(fs.existsSync(skill), `missing ${skill}`);
});

test('no version is pinned, so installs follow the latest commit', () => {
  assert.equal(plugin.version, undefined);
  assert.equal(entry.version, undefined);
});

test('the plugin description matches package.json', () => {
  assert.equal(plugin.description, read('package.json').description);
  assert.equal(entry.description, plugin.description);
});
