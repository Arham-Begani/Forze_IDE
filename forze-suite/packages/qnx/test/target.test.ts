import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePidin, parseSlog2, parseUname, splitProbe, summarizeProcesses, deployAndRun, sshCommand } from '../src/target.ts';
import { archFromUname, makeBuildPlan, parseQccVersion, parseSdpEnv, qccBuildPlan, cmakeToolchainFile } from '../src/toolchain.ts';
import { parseRtProbe, bucketLabels, verdict, rtProbeArgs } from '../src/rtprobe.ts';

test('uname from a QNX target', () => {
  const u = parseUname('QNX qnxpi 8.0.0 2025/07/30-19:22:38EDT x86_64\n');
  assert.ok(u?.isQnx);
  assert.equal(u?.release, '8.0.0');
  assert.equal(u?.machine, 'x86_64');
  assert.equal(archFromUname(u!.machine), 'x86_64');
  assert.equal(archFromUname('aarch64le'), 'aarch64le');
});

test('pidin rows, including threads without a name column', () => {
  const out = `     pid tid name               prio STATE       Blocked
       1   1 /procnto-smp-instr   0f READY
       1   2 /procnto-smp-instr 255r RECEIVE     1
   12290   1 sbin/devb-virtio    10r RECEIVE     1
   12290   2                     21r RECEIVE     4
  262150   1 ./sensor-gateway    10r NANOSLEEP
  262150   2 ./sensor-gateway    40f NANOSLEEP
`;
  const t = parsePidin(out);
  assert.equal(t.length, 6);
  assert.equal(t[3]?.name, 'sbin/devb-virtio');
  assert.equal(t[5]?.policy, 'FIFO');
  assert.equal(t[5]?.priority, 40);
  const p = summarizeProcesses(t);
  assert.equal(p[0]?.pid, 1);
  assert.equal(p.find((x) => x.pid === 262150)?.threads, 2);
});

test('slog2info lines', () => {
  const s = parseSlog2(`Jan 01 00:00:01.338 slogger2.4099 slogger2 0 -----ONLINE-----
Jan 01 00:00:03.011 sensor_gateway.262150 main 5 0 sample=42
garbage line`);
  assert.equal(s.length, 2);
  assert.equal(s[1]?.severityName, 'INFO');
  assert.equal(s[1]?.message, 'sample=42');
});

test('slog2info lines forwarded from syslog (QNX 8.0 output)', () => {
  const s = parseSlog2(
    'Dec 02 10:05:32.079  dhcpcd.221199  default  0  <30>Dec 02 10:05:32 dhcpcd[225297-1]: vtnet0: leased 192.168.122.234 for 3600 seconds',
  );
  assert.equal(s.length, 1);
  assert.equal(s[0]?.severityName, 'INFO');
  assert.equal(s[0]?.source, 'dhcpcd.221199');
  assert.equal(s[0]?.message, 'vtnet0: leased 192.168.122.234 for 3600 seconds');
  const plain = parseSlog2('Dec 02 10:05:00.100  slogger2.4099  slogger2  0  -----ONLINE-----');
  assert.equal(plain[0]?.severityName, 'LOG');
  assert.equal(plain[0]?.message, '-----ONLINE-----');
});

test('probe sections split', () => {
  const s = splitProbe('@@uname\nQNX a 8.0.0 x x86_64\n@@pidin\nrow\n@@slog2\n\n@@end\nignored');
  assert.match(s.uname ?? '', /QNX/);
  assert.equal(s.pidin, 'row');
  assert.equal(s.slog2, '');
});

test('ssh and deploy commands quote safely', () => {
  const cmd = sshCommand({ host: '10.0.2.15', port: 2222 }, 'echo "a b"');
  assert.match(cmd, /-p 2222 root@10\.0\.2\.15 'echo "a b"'$/);
  const steps = deployAndRun({ host: 'qnx' }, '/tmp/build/app', ['-n', '5']);
  assert.equal(steps.length, 3);
  assert.match(steps[1]!, /^scp .* \/tmp\/build\/app root@qnx:\/data\/home\/root\/forze\/app$/);
  assert.match(steps[2]!, /chmod \+x/);
});

test('SDP environment and qcc -V', () => {
  const env = parseSdpEnv('QNX_HOST=/opt/qnx800/host/linux/x86_64\nQNX_TARGET=/opt/qnx800/target/qnx\nFOO=1');
  assert.equal(env?.QNX_TARGET, '/opt/qnx800/target/qnx');
  assert.equal(parseSdpEnv('PATH=/bin'), null);
  const v = parseQccVersion('cc: targets available in /opt/qnx800/host/linux/x86_64/etc/qcc:\n        12.2.0,gcc_ntoaarch64le\n        12.2.0,gcc_ntox86_64\t(default)\n');
  assert.equal(v?.version, '12.2.0');
  assert.deepEqual(v?.variants, ['gcc_ntoaarch64le', 'gcc_ntox86_64']);
});

test('build plans', () => {
  const m = makeBuildPlan('/w/app', 'x86_64');
  assert.match(m.command, /^make -C \/w\/app -B -j4 CC='qcc -Vgcc_ntox86_64' CXX='q\+\+ -Vgcc_ntox86_64_cxx'/);
  const q = qccBuildPlan(['a.c'], 'out/app', 'aarch64le', { libs: ['socket'] });
  assert.equal(q.command, 'qcc -Vgcc_ntoaarch64le -O2 -Wall -o out/app a.c -lsocket');
  assert.match(cmakeToolchainFile('x86_64'), /CMAKE_SYSTEM_NAME QNX/);
});

test('rt probe JSON', () => {
  const line = '{"tool":"forze-rt-probe","os":"QNX","cpus":2,"tick_ns":1000000,"policy":"FIFO","priority":50,"period_us":1000,"samples":5000,"load_threads":2,"min_ns":2100,"p50_ns":5200,"p99_ns":9900,"p999_ns":15000,"max_ns":21000,"mean_ns":5600,"buckets_us":[5,10,20,50,100,200,500,1000,2000,5000,10000],"hist":[1000,3900,90,8,2,0,0,0,0,0,0,0]}';
  const r = parseRtProbe(`noise\n${line}\n`);
  assert.ok(r);
  assert.equal(bucketLabels(r).length, r.hist.length);
  assert.match(verdict(r), /p99\.9 latency 15\.0 µs \(1\.5% of the period\)/);
  assert.equal(parseRtProbe('{"tool":"other"}'), null);
  assert.deepEqual(rtProbeArgs({ loadThreads: 2 }), ['-p', '1000', '-n', '5000', '-r', '50', '-l', '2']);
});

test('inSdp expands ~ and quotes paths', async () => {
  const { inSdp } = await import('../src/toolchain.ts');
  assert.equal(inSdp('~/qnx800', 'qcc -V'), `bash -c '. "$HOME"/qnx800/qnxsdp-env.sh >/dev/null && qcc -V'`);
  assert.equal(inSdp('/opt/my qnx/', 'make'), `bash -c '. '\\''/opt/my qnx/qnxsdp-env.sh'\\'' >/dev/null && make'`);
  // the wrapped command runs the same under sh and bash
  const { execSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const dir = mkdtempSync('/tmp/forze sdp ');
  writeFileSync(`${dir}/qnxsdp-env.sh`, 'export QNX_HOST="$(dirname "${BASH_SOURCE[0]}")/host"\n');
  assert.equal(execSync(inSdp(dir, 'echo "$QNX_HOST"'), { shell: '/bin/sh' }).toString().trim(), `${dir}/host`);
});
