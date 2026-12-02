import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseQccOutput, summarize } from '../src/diagnostics.ts';

const LOG = `
main.c:17:10: fatal error: sys/epoll.h: No such file or directory
   17 | #include <sys/epoll.h>
      |          ^~~~~~~~~~~~~
main.c:41:5: warning: implicit declaration of function 'sched_setaffinity' [-Wimplicit-function-declaration]
/tmp/ccX.o: in function \`udp_socket':
main.c:(.text+0x1a): undefined reference to \`socket'
main.c:(.text+0x3f): undefined reference to \`bind'
ld: cannot find -lrt: No such file or directory
cc: error: linker command failed
`;

test('qcc output is parsed and explained in QNX terms', () => {
  const d = parseQccOutput(LOG);
  const epoll = d.find((x) => x.ruleId === 'QNX001');
  assert.ok(epoll);
  assert.equal(epoll.line, 17);
  assert.equal(epoll.severity, 'error');
  assert.ok(d.find((x) => x.ruleId === 'QNX006' && x.severity === 'warning'));
  const sock = d.filter((x) => x.ruleId === 'QNX201');
  assert.equal(sock.length, 2);
  assert.ok(sock.every((x) => x.kind === 'link'));
  assert.ok(d.find((x) => x.ruleId === 'QNX103'));
  const s = summarize(d);
  assert.ok(s.explained >= 5);
});

test('unknown libraries get a generic hint', () => {
  const d = parseQccOutput('ld: cannot find -lsystemd');
  assert.equal(d[0]?.ruleId, undefined);
  assert.match(d[0]?.hint ?? '', /not in the QNX SDP/);
});
