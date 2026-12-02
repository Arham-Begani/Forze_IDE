import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '..', 'bin', 'forze-qnx.mjs');
const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });

test('scan --json reports findings', () => {
  const r = run('scan', join(here, '..', 'examples', 'sensor-gateway'), '--json');
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(r.stdout);
  assert.ok(report.counts.error > 0);
});

test('scan --fix edits the Makefile in place', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fq-'));
  cpSync(join(here, '..', 'examples', 'sensor-gateway'), dir, { recursive: true });
  const r = run('scan', dir, '--fix');
  assert.equal(r.status, 0, r.stderr);
  const mk = readFileSync(join(dir, 'Makefile'), 'utf8');
  assert.match(mk, /CC = qcc/);
  assert.match(mk, /-lsocket/);
});

test('scan --sarif writes SARIF', () => {
  const out = join(mkdtempSync(join(tmpdir(), 'fq-')), 'r.sarif');
  run('scan', join(here, '..', 'examples', 'sensor-gateway'), '--sarif', out);
  const s = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(s.version, '2.1.0');
  assert.ok(s.runs[0].results.length > 0);
});

test('explain reads a log from stdin', () => {
  const r = spawnSync(process.execPath, [cli, 'explain', '-'], {
    input: "main.c:(.text+0x1a): undefined reference to `socket'\n",
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1' },
  });
  assert.match(r.stdout, /QNX201/);
});
