/**
 * forze-qnx: the QNX Studio engine from Forze IDE as a command-line tool.
 *
 *   forze-qnx scan [dir] [--json] [--sarif out.sarif] [--fix]
 *   forze-qnx doctor [--sdp <dir>]
 *   forze-qnx build [dir] [--arch x86_64|aarch64le] [--sdp <dir>]
 *   forze-qnx explain <build.log | ->
 *   forze-qnx probe --host <ip> [--port 22] [--user root]
 *   forze-qnx deploy <binary> --host <ip> [-- args...]
 *   forze-qnx rt --host <ip> [--sdp <dir>] [--arch x86_64] [--load N] [--clock <ns>] [--period <us>] [--samples N]
 *   forze-qnx verify-rules [--sdp <dir>] [--arch x86_64] [--out rules.json]
 *   forze-qnx toolchain-file [--arch x86_64]
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addLibSocket, analyzeProject, applyRewrites, classify, type PortReport, type SourceFile } from './analyze.ts';
import { parseQccOutput, summarize } from './diagnostics.ts';
import { MISSING_LIBSOCKET, RULES } from './rules.ts';
import { parseRtProbe, rtProbeArgs, verdict, RT_PROBE_NAME } from './rtprobe.ts';
import { toSarif } from './sarif.ts';
import {
  TARGET_PROBE_SCRIPT,
  deployAndRun,
  parsePidin,
  parseSlog2,
  parseUname,
  splitProbe,
  sshCommand,
  summarizeProcesses,
  type QnxTarget,
} from './target.ts';
import {
  VARIANTS,
  cmakeToolchainFile,
  inSdp,
  makeBuildPlan,
  parseQccVersion,
  parseSdpEnv,
  qccBuildPlan,
  type QnxArch,
} from './toolchain.ts';

const VERSION = '0.1.0';
const here = dirname(fileURLToPath(import.meta.url));
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code: string, s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const red = (s: string) => c('31', s);
const yellow = (s: string) => c('33', s);
const green = (s: string) => c('32', s);
const dim = (s: string) => c('2', s);
const bold = (s: string) => c('1', s);

interface Args {
  _: string[];
  rest: string[];
  flags: Record<string, string | boolean>;
}

function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], rest: [], flags: {} };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i] as string;
    if (a === '--') {
      out.rest = argv.slice(i + 1);
      break;
    }
    if (a.startsWith('--')) {
      const [k, v] = a.slice(2).split('=', 2) as [string, string | undefined];
      const next = argv[i + 1];
      if (v !== undefined) out.flags[k] = v;
      else if (next !== undefined && !next.startsWith('--')) {
        out.flags[k] = next;
        i += 1;
      } else out.flags[k] = true;
    } else out._.push(a);
  }
  return out;
}

function str(a: Args, k: string, d?: string): string | undefined {
  const v = a.flags[k];
  return typeof v === 'string' ? v : d;
}

function sh(cmd: string, opts: { input?: string; timeoutMs?: number } = {}) {
  const r = spawnSync('bash', ['-c', cmd], {
    encoding: 'utf8',
    input: opts.input,
    timeout: opts.timeoutMs ?? 10 * 60_000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'build', 'dist', 'target', '.forze', 'out']);

export function walk(root: string, maxFiles = 5000): SourceFile[] {
  const files: SourceFile[] = [];
  const visit = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (files.length >= maxFiles) return;
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) {
        if (!SKIP_DIRS.has(name) && !name.startsWith('.')) visit(p);
      } else if (st.size < 2_000_000) {
        const rel = relative(root, p).split('\\').join('/');
        if (classify(rel)) files.push({ path: rel, text: readFileSync(p, 'utf8') });
      }
    }
  };
  const st = statSync(root);
  if (st.isFile()) return [{ path: root.split('/').pop() ?? root, text: readFileSync(root, 'utf8') }];
  visit(root);
  return files;
}

function printReport(report: PortReport, root: string) {
  const sev = (s: string) => (s === 'error' ? red('error  ') : s === 'warning' ? yellow('warning') : dim('info   '));
  console.log(bold(`Forze QNX scan · ${root}`));
  console.log(dim(`${report.sourceFiles} source files, ${report.buildFiles} build files`));
  for (const f of report.findings) {
    console.log(`${sev(f.severity)} ${f.ruleId} ${f.path}:${f.line}:${f.column}  ${bold(f.title)}`);
    console.log(dim(`         ${f.snippet}`));
    console.log(`         → ${f.fix}${f.replacement !== undefined ? green(' [auto-fix]') : ''}`);
  }
  const { error, warning, info } = report.counts;
  const r = report.readiness;
  const tone = r >= 90 ? green : r >= 60 ? yellow : red;
  console.log(`\n${error} errors, ${warning} warnings, ${info} notes · QNX 8.0 readiness ${tone(`${r}/100`)}`);
}

function cmdScan(a: Args): number {
  const root = resolve(a._[1] ?? '.');
  const files = walk(root);
  let report = analyzeProject(files);
  if (a.flags.fix) {
    let changed = 0;
    for (const f of files) {
      const { text, applied } = applyRewrites(f, report.findings);
      let next = text;
      if (report.findings.some((x) => x.ruleId === MISSING_LIBSOCKET.id) && classify(f.path) === 'build') {
        const withSock = addLibSocket({ path: f.path, text: next });
        if (withSock && !/-lsocket|\bsocket\b/.test(text)) next = withSock;
      }
      if (next !== f.text) {
        writeFileSync(join(statSync(root).isFile() ? dirname(root) : root, f.path), next);
        f.text = next;
        changed += 1;
        console.log(green(`fixed ${f.path}`) + dim(` (${applied.map((x) => x.ruleId).join(', ') || 'QNX201'})`));
      }
    }
    if (changed) report = analyzeProject(files);
  }
  const sarifOut = str(a, 'sarif');
  if (sarifOut) writeFileSync(sarifOut, JSON.stringify(toSarif(report, VERSION), null, 2));
  if (a.flags.json) console.log(JSON.stringify(report, null, 2));
  else printReport(report, root);
  return report.counts.error > 0 && a.flags.strict ? 1 : 0;
}

function sdpDir(a: Args): string | null {
  const flag = str(a, 'sdp') ?? process.env.QNX_SDP ?? null;
  if (flag) return resolve(flag);
  if (process.env.QNX_HOST && process.env.QNX_TARGET) return null; // already in the environment
  const guess = join(process.env.HOME ?? '', 'qnx800');
  try {
    statSync(join(guess, 'qnxsdp-env.sh'));
    return guess;
  } catch {
    return null;
  }
}

function withSdp(a: Args, cmd: string): string {
  const d = sdpDir(a);
  return d ? inSdp(d, cmd) : cmd;
}

function cmdDoctor(a: Args): number {
  const r = sh(withSdp(a, 'env; echo @@qcc; qcc -V 2>&1; echo @@uname; uname -srm'));
  const [envPart, rest = ''] = r.stdout.split('@@qcc');
  const [qccPart = ''] = rest.split('@@uname');
  const env = parseSdpEnv(envPart ?? '');
  const qcc = parseQccVersion(qccPart);
  console.log(bold('Forze QNX doctor'));
  console.log(`QNX_HOST    ${env?.QNX_HOST ?? red('not set')}`);
  console.log(`QNX_TARGET  ${env?.QNX_TARGET ?? red('not set')}`);
  console.log(`qcc         ${qcc ? green(`gcc ${qcc.version}`) : red('not found')}`);
  if (qcc) console.log(`variants    ${qcc.variants.join(', ')}`);
  for (const v of Object.values(VARIANTS)) {
    const ok = qcc?.variants.includes(v.cVariant);
    console.log(`  ${ok ? green('✓') : red('✗')} ${v.label} (${v.cVariant})`);
  }
  return env && qcc ? 0 : 1;
}

function cmdBuild(a: Args): number {
  const dir = resolve(a._[1] ?? '.');
  const arch = (str(a, 'arch', 'x86_64') as QnxArch) ?? 'x86_64';
  if (!VARIANTS[arch]) throw new Error(`unknown arch ${arch}`);
  const plan = makeBuildPlan(dir, arch, { target: str(a, 'target') });
  console.log(bold(`Building for QNX 8.0 ${VARIANTS[arch].label}`));
  console.log(dim(`$ ${plan.command}`));
  const r = sh(withSdp(a, `${plan.command} 2>&1`));
  process.stdout.write(r.stdout);
  const diags = parseQccOutput(r.stdout);
  const s = summarize(diags);
  for (const d of diags.filter((x) => x.hint)) {
    console.log(`${yellow('forze')} ${d.ruleId ?? ''} ${d.file ? `${d.file}${d.line ? `:${d.line}` : ''} ` : ''}${d.hint}`);
  }
  console.log(r.code === 0 ? green('build ok') : red(`build failed (${s.errors} errors, ${s.explained} explained by Forze)`));
  return r.code;
}

function cmdExplain(a: Args): number {
  const src = a._[1] ?? '-';
  const text = src === '-' ? readFileSync(0, 'utf8') : readFileSync(src, 'utf8');
  const diags = parseQccOutput(text);
  if (a.flags.json) {
    console.log(JSON.stringify(diags, null, 2));
    return 0;
  }
  for (const d of diags) {
    const where = d.file ? `${d.file}${d.line ? `:${d.line}` : ''}${d.column ? `:${d.column}` : ''}` : d.kind;
    console.log(`${d.severity === 'error' ? red('error') : yellow(d.severity)} ${where}  ${d.message}`);
    if (d.hint) console.log(`      ${green('→')} ${d.ruleId}: ${d.hint}`);
  }
  const s = summarize(diags);
  console.log(dim(`${s.errors} errors, ${s.warnings} warnings, ${s.explained} explained`));
  return 0;
}

function target(a: Args): QnxTarget {
  const host = str(a, 'host') ?? process.env.QNX_TARGET_HOST;
  if (!host) throw new Error('--host <ip> is required (or set QNX_TARGET_HOST)');
  return {
    host,
    port: Number(str(a, 'port', process.env.QNX_TARGET_PORT ?? '22')),
    user: str(a, 'user', 'root'),
    ...(str(a, 'identity') ? { identity: str(a, 'identity') } : {}),
  };
}

function cmdProbe(a: Args): number {
  const t = target(a);
  const r = sh(sshCommand(t, TARGET_PROBE_SCRIPT), { timeoutMs: 60_000 });
  if (r.code !== 0 && !r.stdout) {
    console.error(red(`ssh failed: ${r.stderr.trim()}`));
    return r.code;
  }
  const s = splitProbe(r.stdout);
  const u = parseUname(s.uname ?? '');
  const procs = summarizeProcesses(parsePidin(s.pidin ?? ''));
  const logs = parseSlog2(s.slog2 ?? '');
  if (a.flags.json) {
    console.log(JSON.stringify({ uname: u, processes: procs, slog2: logs }, null, 2));
    return 0;
  }
  console.log(bold(`Target ${t.host}`) + `  ${u ? `${u.sysname} ${u.release} ${u.machine}` : 'unknown'}`);
  console.log(dim(`${procs.length} processes, ${procs.reduce((n, p) => n + p.threads, 0)} threads`));
  for (const p of procs.slice(0, 15)) {
    console.log(`  ${String(p.pid).padStart(8)}  prio ${String(p.maxPriority).padStart(3)}  ${String(p.threads).padStart(3)} thr  ${p.name}`);
  }
  console.log(dim(`last ${Math.min(10, logs.length)} slog2 entries:`));
  for (const l of logs.slice(-10)) console.log(`  ${l.time}  ${l.severityName.padEnd(8)} ${l.source}  ${l.message}`);
  return 0;
}

function cmdDeploy(a: Args): number {
  const bin = a._[1];
  if (!bin) throw new Error('usage: forze-qnx deploy <binary> --host <ip> [-- args]');
  const t = target(a);
  let code = 0;
  for (const cmd of deployAndRun(t, resolve(bin), a.rest)) {
    console.log(dim(`$ ${cmd}`));
    const r = sh(cmd, { timeoutMs: 5 * 60_000 });
    process.stdout.write(r.stdout);
    process.stderr.write(r.stderr);
    code = r.code;
    if (code !== 0) break;
  }
  return code;
}

function probeSource(): string {
  return join(here, '..', 'assets', `${RT_PROBE_NAME}.c`);
}

function cmdRt(a: Args): number {
  const arch = (str(a, 'arch', 'x86_64') as QnxArch) ?? 'x86_64';
  const out = join(mkdtempSync(join(tmpdir(), 'forze-qnx-')), RT_PROBE_NAME);
  const plan = qccBuildPlan([probeSource()], out, arch, { flags: ['-O2', '-Wall'] });
  console.log(dim(`$ ${plan.command}`));
  const b = sh(withSdp(a, `${plan.command} 2>&1`));
  if (b.code !== 0) {
    process.stdout.write(b.stdout);
    return b.code;
  }
  const t = target(a);
  const args = rtProbeArgs({
    periodUs: Number(str(a, 'period', '1000')),
    samples: Number(str(a, 'samples', '5000')),
    priority: Number(str(a, 'prio', '50')),
    loadThreads: Number(str(a, 'load', '0')),
    clockPeriodNs: Number(str(a, 'clock', '0')),
  });
  let output = '';
  for (const cmd of deployAndRun(t, out, args)) {
    const r = sh(cmd, { timeoutMs: 10 * 60_000 });
    output += r.stdout;
    if (r.code !== 0) {
      process.stderr.write(r.stderr);
      return r.code;
    }
  }
  const res = parseRtProbe(output);
  if (!res) {
    console.error(red('could not read probe output'));
    console.error(output);
    return 1;
  }
  if (a.flags.json) console.log(JSON.stringify(res));
  else {
    console.log(bold(`${res.os} · ${res.cpus} CPU · tick ${res.tick_ns > 0 ? `${res.tick_ns / 1000} µs` : 'n/a'}`));
    console.log(verdict(res));
  }
  return 0;
}

function cmdVerifyRules(a: Args): number {
  const arch = (str(a, 'arch', 'x86_64') as QnxArch) ?? 'x86_64';
  const work = mkdtempSync(join(tmpdir(), 'forze-rules-'));
  const results: Array<{ id: string; title: string; buildsOnQnx: boolean; firstError: string }> = [];
  const all = [...RULES, MISSING_LIBSOCKET];
  for (const rule of all) {
    if (!rule.probe) continue;
    const src = join(work, `${rule.id}.c`);
    writeFileSync(src, `${rule.probe.code}\n`);
    const plan = qccBuildPlan([src], join(work, rule.id), arch, {
      flags: ['-O0', '-w'],
      libs: rule.probe.libs ?? [],
    });
    const r = sh(withSdp(a, `${plan.command} 2>&1`));
    const firstError =
      r.stdout
        .split('\n')
        .find((l) => /error|undefined reference|cannot find/i.test(l))
        ?.trim() ?? '';
    results.push({ id: rule.id, title: rule.title, buildsOnQnx: r.code === 0, firstError });
    console.log(`${r.code === 0 ? yellow('builds ') : green('fails  ')} ${rule.id} ${rule.title}${firstError ? dim(`  ${firstError}`) : ''}`);
  }
  const outFile = str(a, 'out');
  if (outFile) writeFileSync(outFile, JSON.stringify({ arch, qnx: '8.0', results }, null, 2));
  return 0;
}

function help() {
  console.log(`forze-qnx ${VERSION} — QNX 8.0 tooling from Forze IDE

Commands:
  scan [dir] [--json] [--sarif file] [--fix] [--strict]   find Linux-isms that break a QNX 8.0 build
  doctor [--sdp dir]                                      check the QNX SDP 8.0 toolchain
  build [dir] [--arch x86_64|aarch64le] [--sdp dir]       build a Makefile project with qcc and explain failures
  explain <log|->                                         explain qcc/ld errors in QNX terms
  probe --host ip [--port n] [--user root]                show uname, processes (pidin) and slog2 logs
  deploy <binary> --host ip [-- args]                     copy to the target and run it
  rt --host ip [--load n] [--clock ns] [--period us]      build, deploy and run the real-time latency probe
  verify-rules [--sdp dir] [--out file]                   compile every rule's probe with the real qcc
  toolchain-file [--arch x86_64]                          print a CMake toolchain file for QNX 8.0`);
}

export function main(argv: string[]): number {
  const a = parseArgs(argv);
  const cmd = a._[0];
  try {
    switch (cmd) {
      case 'scan':
        return cmdScan(a);
      case 'doctor':
        return cmdDoctor(a);
      case 'build':
        return cmdBuild(a);
      case 'explain':
        return cmdExplain(a);
      case 'probe':
        return cmdProbe(a);
      case 'deploy':
        return cmdDeploy(a);
      case 'rt':
        return cmdRt(a);
      case 'verify-rules':
        return cmdVerifyRules(a);
      case 'toolchain-file':
        process.stdout.write(cmakeToolchainFile((str(a, 'arch', 'x86_64') as QnxArch) ?? 'x86_64'));
        return 0;
      case '--version':
      case 'version':
        console.log(VERSION);
        return 0;
      default:
        help();
        return cmd ? 2 : 0;
    }
  } catch (e) {
    console.error(red((e as Error).message));
    return 2;
  }
}

if (process.argv[1] && (process.argv[1].endsWith('cli.ts') || process.argv[1].endsWith('forze-qnx.mjs'))) {
  process.exitCode = main(process.argv.slice(2));
}
