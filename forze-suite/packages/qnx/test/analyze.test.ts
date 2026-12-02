import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addLibSocket, analyzeFile, analyzeProject, applyRewrites, qnxActiveLines, stripComments } from '../src/analyze.ts';
import { RULES } from '../src/rules.ts';

const here = dirname(fileURLToPath(import.meta.url));
const load = (dir: string) =>
  readdirSync(join(here, '..', 'examples', dir)).map((f) => ({
    path: f,
    text: readFileSync(join(here, '..', 'examples', dir, f), 'utf8'),
  }));

test('the Linux sample is flagged for every Linux-ism it uses', () => {
  const r = analyzeProject(load('sensor-gateway'));
  const ids = new Set(r.findings.map((f) => f.ruleId));
  for (const id of ['QNX001', 'QNX004', 'QNX006', 'QNX007', 'QNX009', 'QNX101', 'QNX102', 'QNX103', 'QNX201']) {
    assert.ok(ids.has(id), `expected ${id}`);
  }
  assert.ok(r.readiness < 50);
});

test('the QNX port is clean and keeps its Linux branch', () => {
  const r = analyzeProject(load('sensor-gateway-qnx'));
  assert.deepEqual(r.findings, []);
  assert.equal(r.readiness, 100);
});

test('comments do not trigger rules', () => {
  const f = analyzeFile({ path: 'a.c', text: '// #include <sys/epoll.h>\n/* epoll_wait(x) */\nint x;\n' });
  assert.equal(f.length, 0);
});

test('stripComments keeps positions', () => {
  const src = 'a /* b\nc */ d // e\n"/* not a comment */"';
  const out = stripComments(src, 'source');
  assert.equal(out.length, src.length);
  assert.ok(out.includes('"/* not a comment */"'));
});

test('preprocessor branches are followed for QNX', () => {
  const lines = [
    '#ifdef __QNX__', 'qnx();', '#else', 'linux();', '#endif',
    '#if defined(__linux__)', 'linux2();', '#elif defined(__QNX__)', 'qnx2();', '#endif',
    '#ifndef __QNX__', 'linux3();', '#endif',
    '#if FOO', 'maybe();', '#else', 'maybe2();', '#endif',
  ];
  const on = qnxActiveLines(lines);
  const get = (s: string) => on[lines.indexOf(s)];
  assert.equal(get('qnx();'), true);
  assert.equal(get('linux();'), false);
  assert.equal(get('linux2();'), false);
  assert.equal(get('qnx2();'), true);
  assert.equal(get('linux3();'), false);
  assert.equal(get('maybe();'), true);
  assert.equal(get('maybe2();'), true);
});

test('auto-fixes rewrite the Makefile', () => {
  const files = load('sensor-gateway');
  const r = analyzeProject(files);
  const mk = files.find((f) => f.path === 'Makefile')!;
  const { text, applied } = applyRewrites(mk, r.findings);
  assert.equal(applied.length, 3);
  assert.match(text, /^CC = qcc$/m);
  assert.doesNotMatch(text, /-lpthread|-lrt/);
  const withSock = addLibSocket({ path: 'Makefile', text })!;
  assert.match(withSock, /LDLIBS =\s*-lsocket/);
  const after = analyzeProject([{ path: 'Makefile', text: withSock }, ...files.filter((f) => f.path !== 'Makefile')]);
  assert.ok(!after.findings.some((f) => f.ruleId === 'QNX201' || f.path === 'Makefile'));
});

test('addLibSocket handles CMake', () => {
  const out = addLibSocket({ path: 'CMakeLists.txt', text: 'add_executable(app main.c)\ntarget_link_libraries(app m)\n' });
  assert.equal(out, 'add_executable(app main.c)\ntarget_link_libraries(app socket m)\n');
});

test('CMake projects without a QNX toolchain get a note', () => {
  const f = analyzeFile({ path: 'CMakeLists.txt', text: 'cmake_minimum_required(VERSION 3.16)\nproject(app C)\n' });
  assert.equal(f[0]?.ruleId, 'QNX104');
  const g = analyzeFile({ path: 'CMakeLists.txt', text: 'set(CMAKE_SYSTEM_NAME QNX)\nproject(app C)\n' });
  assert.equal(g.length, 0);
});

test('every rule has a unique id, a fix and a non-global pattern', () => {
  const ids = new Set<string>();
  for (const r of RULES) {
    assert.ok(!ids.has(r.id), r.id);
    ids.add(r.id);
    assert.ok(r.fix.length > 10);
    assert.equal(r.pattern.global, false);
  }
});

test('every source rule fires on its own probe', () => {
  for (const r of RULES) {
    if (r.kind !== 'source' || !r.probe) continue;
    const f = analyzeFile({ path: 'probe.c', text: r.probe.code });
    assert.ok(f.some((x) => x.ruleId === r.id), `${r.id} should flag its probe`);
  }
});
