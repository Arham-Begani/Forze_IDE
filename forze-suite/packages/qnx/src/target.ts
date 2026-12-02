/**
 * Talking to a QNX 8.0 target (QEMU image or Raspberry Pi) over SSH, and
 * parsing what QNX's own tools print: uname, pidin and slog2info.
 */
import { shq } from './toolchain.ts';

export interface QnxTarget {
  host: string;
  user?: string;
  port?: number;
  /** Private key path; QNX quick-start images also accept root/root over ssh. */
  identity?: string;
  /** Directory on the target for deployed binaries. */
  deployDir?: string;
}

const SSH_OPTS = ['-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR', '-o', 'ConnectTimeout=8'];

function dest(t: QnxTarget): string {
  return `${t.user ?? 'root'}@${t.host}`;
}

function idArgs(t: QnxTarget): string[] {
  return t.identity ? ['-i', t.identity] : [];
}

export function sshArgs(t: QnxTarget, remoteCommand: string): string[] {
  return [...SSH_OPTS, ...idArgs(t), '-p', String(t.port ?? 22), dest(t), remoteCommand];
}

export function sshCommand(t: QnxTarget, remoteCommand: string): string {
  return ['ssh', ...sshArgs(t, remoteCommand)].map(shq).join(' ');
}

export function scpCommand(t: QnxTarget, localPath: string, remotePath: string): string {
  return ['scp', ...SSH_OPTS, ...idArgs(t), '-P', String(t.port ?? 22), localPath, `${dest(t)}:${remotePath}`]
    .map(shq)
    .join(' ');
}

export function deployDir(t: QnxTarget): string {
  return t.deployDir ?? '/data/home/root/forze';
}

/** Commands to copy a binary to the target, mark it executable and run it. */
export function deployAndRun(t: QnxTarget, localBinary: string, args: string[] = []): string[] {
  const name = localBinary.split('/').pop() ?? 'app';
  const remote = `${deployDir(t)}/${name}`;
  return [
    sshCommand(t, `mkdir -p ${shq(deployDir(t))} && rm -f ${shq(remote)}`),
    scpCommand(t, localBinary, remote),
    sshCommand(t, `chmod +x ${shq(remote)} && ${[remote, ...args].map(shq).join(' ')}`),
  ];
}

export interface UnameInfo {
  sysname: string;
  nodename: string;
  release: string;
  version: string;
  machine: string;
  isQnx: boolean;
}

/** Parse `uname -a`. On QNX: `QNX <node> 8.0.0 <date-version> <machine>`. */
export function parseUname(output: string): UnameInfo | null {
  const line = output.split(/\r?\n/).find((l) => l.trim());
  if (!line) return null;
  const parts = line.trim().split(/\s+/);
  if (parts.length < 3) return null;
  const sysname = parts[0] ?? '';
  return {
    sysname,
    nodename: parts[1] ?? '',
    release: parts[2] ?? '',
    version: parts.slice(3, -1).join(' '),
    machine: parts.length > 3 ? (parts[parts.length - 1] ?? '') : '',
    isQnx: /^QNX$/i.test(sysname),
  };
}

export interface PidinThread {
  pid: number;
  tid: number;
  name: string;
  priority: number;
  /** Scheduling policy letter from pidin: f = FIFO, r = round-robin, o = other, s = sporadic. */
  policy: 'FIFO' | 'RR' | 'OTHER' | 'SPORADIC' | 'UNKNOWN';
  state: string;
  blocked: string;
}

const POLICY: Record<string, PidinThread['policy']> = { f: 'FIFO', r: 'RR', o: 'OTHER', s: 'SPORADIC' };

/**
 * Parse default `pidin` output:
 *
 *      pid tid name               prio STATE       Blocked
 *        1   1 /procnto-smp-instr   0f READY
 *   126989   1 sbin/devb-virtio    10r RECEIVE     1
 *
 * The name column can be empty for threads after the first one of a process.
 */
export function parsePidin(output: string): PidinThread[] {
  const rows: PidinThread[] = [];
  let lastName = '';
  for (const raw of output.split(/\r?\n/)) {
    if (!raw.trim() || /^\s*pid\s+tid\s+name/i.test(raw)) continue;
    const full = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\d+)([a-z?])\s+(\S+)\s*(.*)$/.exec(raw);
    const nameless = full ? null : /^\s*(\d+)\s+(\d+)\s+(\d+)([a-z?])\s+(\S+)\s*(.*)$/.exec(raw);
    if (full) {
      const [, pid, tid, name, prio, pol, state, blocked] = full;
      lastName = name ?? '';
      rows.push({
        pid: Number(pid),
        tid: Number(tid),
        name: lastName,
        priority: Number(prio),
        policy: POLICY[pol ?? ''] ?? 'UNKNOWN',
        state: state ?? '',
        blocked: (blocked ?? '').trim(),
      });
    } else if (nameless) {
      const [, pid, tid, prio, pol, state, blocked] = nameless;
      rows.push({
        pid: Number(pid),
        tid: Number(tid),
        name: lastName,
        priority: Number(prio),
        policy: POLICY[pol ?? ''] ?? 'UNKNOWN',
        state: state ?? '',
        blocked: (blocked ?? '').trim(),
      });
    }
  }
  return rows;
}

export interface ProcessSummary {
  pid: number;
  name: string;
  threads: number;
  maxPriority: number;
  states: Record<string, number>;
}

export function summarizeProcesses(threads: PidinThread[]): ProcessSummary[] {
  const map = new Map<number, ProcessSummary>();
  for (const t of threads) {
    const p = map.get(t.pid) ?? { pid: t.pid, name: t.name, threads: 0, maxPriority: 0, states: {} };
    p.threads += 1;
    p.maxPriority = Math.max(p.maxPriority, t.priority);
    p.states[t.state] = (p.states[t.state] ?? 0) + 1;
    map.set(t.pid, p);
  }
  return [...map.values()].sort((a, b) => b.maxPriority - a.maxPriority || a.pid - b.pid);
}

export interface Slog2Entry {
  time: string;
  /** buffer-set name, usually the process name plus its pid. */
  source: string;
  buffer: string;
  severity: number;
  severityName: string;
  message: string;
  raw: string;
}

const SLOG_SEVERITY = ['SHUTDOWN', 'CRITICAL', 'ERROR', 'WARNING', 'NOTICE', 'INFO', 'DEBUG1', 'DEBUG2'];
const SYSLOG_LEVEL = ['EMERG', 'ALERT', 'CRIT', 'ERROR', 'WARNING', 'NOTICE', 'INFO', 'DEBUG'];

/**
 * Parse `slog2info` lines. Seen on QNX 8.0:
 * `Dec 02 10:05:32.079  dhcpcd.221199  default  0  <30>Dec 02 10:05:32 dhcpcd[225297-1]: vtnet0: leased …`
 * i.e. time, buffer set (process.pid), buffer, a numeric code, then the text.
 * When `slog2info -v` style output carries both a severity and a code, the
 * first number is the slog2 severity. Messages forwarded from syslog keep
 * their `<PRI>` prefix, which gives the level (PRI & 7) and is stripped along
 * with the repeated syslog header.
 */
export function parseSlog2(output: string): Slog2Entry[] {
  const out: Slog2Entry[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const m = /^\s*([A-Z][a-z]{2}\s+\d{1,2}\s+[\d:.]+)\s+(\S+)\s+(\S+)\s+(\d+)\s+(?:(\d+)\s+)?(.*)$/.exec(raw);
    if (!m) continue;
    let message = (m[6] ?? '').trim();
    let severity = -1;
    let severityName = '';
    if (m[5] !== undefined && Number(m[4]) <= 7) {
      severity = Number(m[4]);
      severityName = SLOG_SEVERITY[severity] ?? '';
    }
    const pri = /^<(\d{1,3})>/.exec(message);
    if (pri) {
      const level = Number(pri[1]) & 7;
      severity = level;
      severityName = SYSLOG_LEVEL[level] ?? '';
      message = message
        .slice(pri[0].length)
        .replace(/^[A-Z][a-z]{2}\s+\d{1,2}\s+[\d:]+\s+\S+?(?:\[[^\]]*\])?:\s*/, '')
        .trim();
    }
    out.push({
      time: m[1] ?? '',
      source: m[2] ?? '',
      buffer: m[3] ?? '',
      severity,
      severityName: severityName || 'LOG',
      message,
      raw,
    });
  }
  return out;
}

/** One command that prints everything Forze's target panel shows. */
export const TARGET_PROBE_SCRIPT = [
  'echo "@@uname"; uname -a',
  'echo "@@pidin"; pidin',
  'echo "@@slog2"; slog2info 2>/dev/null | tail -n 200',
  'echo "@@end"',
].join('; ');

/** Split the probe output into its sections. */
export function splitProbe(output: string): Record<string, string> {
  const sections: Record<string, string> = {};
  let current: string | null = null;
  let buf: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    const m = /^@@(\w+)$/.exec(line.trim());
    if (m) {
      if (current) sections[current] = buf.join('\n');
      current = m[1] === 'end' ? null : (m[1] ?? null);
      buf = [];
    } else if (current) buf.push(line);
  }
  if (current) sections[current] = buf.join('\n');
  return sections;
}
