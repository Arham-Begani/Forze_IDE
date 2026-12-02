/**
 * Parse qcc / q++ / ld output into structured diagnostics, and explain QNX-
 * specific failures (missing libsocket, Linux-only headers) in plain words.
 */

export interface QccDiagnostic {
  kind: 'compile' | 'link';
  severity: 'error' | 'warning' | 'note';
  file?: string;
  line?: number;
  column?: number;
  message: string;
  /** QNX rule that explains this failure, when Forze recognises it. */
  ruleId?: string;
  hint?: string;
  raw: string;
}

const COMPILE = /^(.+?):(\d+):(?:(\d+):)?\s+(fatal error|error|warning|note):\s+(.*)$/;
const UNDEF = /^(?:(.+?):(?:\(\.text[^)]*\)|\d+):?\s*)?(?:.*?)undefined reference to [`'"]([\w:~<>, *&]+)['"]/;
const CANNOT_FIND = /cannot find -l([\w+.-]+)/;
const NO_HEADER = /([\w./+-]+\.h(?:pp)?): No such file or directory/;

const SOCKET_FNS = new Set([
  'socket', 'bind', 'listen', 'accept', 'accept4', 'connect', 'getaddrinfo', 'freeaddrinfo', 'gethostbyname',
  'inet_pton', 'inet_ntop', 'inet_addr', 'inet_ntoa', 'setsockopt', 'getsockopt', 'sendto', 'recvfrom', 'sendmsg',
  'recvmsg', 'getsockname', 'getpeername', 'shutdown', 'gai_strerror', 'if_nametoindex',
]);

const HEADER_RULES: Array<[RegExp, string, string]> = [
  [/^sys\/epoll\.h$/, 'QNX001', 'QNX has no epoll; switch the loop to poll() or ionotify() pulses.'],
  [/^linux\//, 'QNX002', 'Linux kernel headers do not exist on QNX; use the POSIX or QNX interface.'],
  [/^sys\/sysinfo\.h$/, 'QNX004', 'Use sysconf() and the system page instead of sysinfo().'],
  [/^sys\/prctl\.h$/, 'QNX007', 'prctl() is Linux-only; use pthread_setname_np() for thread names.'],
  [/^sys\/(?:eventfd|timerfd|signalfd)\.h$/, 'QNX008', 'Use timer_create() with SIGEV_PULSE and sigwaitinfo() on QNX.'],
  [/^sys\/vfs\.h$/, 'QNX011', 'Use statvfs() from <sys/statvfs.h>.'],
  [/^sys\/sendfile\.h$/, 'QNX012', 'Use a read()/write() loop on QNX.'],
  [/^sys\/auxv\.h$/, 'QNX014', 'Use sysconf(_SC_PAGESIZE) and SYSPAGE_ENTRY(cpuinfo).'],
  [/^sys\/inotify\.h$/, 'QNX015', 'Watch the file with stat() polling or a resource manager.'],
];

const SYMBOL_RULES: Array<[RegExp, string, string]> = [
  [/^epoll_/, 'QNX001', 'QNX has no epoll; switch the loop to poll() or ionotify() pulses.'],
  [/^(?:sched|pthread)_[sg]etaffinity/, 'QNX006', 'Pin threads with ThreadCtl(_NTO_TCTL_RUNMASK, ...).'],
  [/^(?:eventfd|timerfd_\w+|signalfd)$/, 'QNX008', 'Use timer_create() with SIGEV_PULSE on QNX.'],
  [/^(?:splice|vmsplice|memfd_create|sendfile)$/, 'QNX012', 'Use read()/write() or shm_open(SHM_ANON).'],
  [/^getauxval$/, 'QNX014', 'Use sysconf(_SC_PAGESIZE) and SYSPAGE_ENTRY(cpuinfo).'],
  [/^prctl$/, 'QNX007', 'Use pthread_setname_np() for thread names.'],
];

export function explainHeader(header: string): { ruleId: string; hint: string } | null {
  for (const [re, ruleId, hint] of HEADER_RULES) if (re.test(header)) return { ruleId, hint };
  return null;
}

export function explainSymbol(symbol: string): { ruleId: string; hint: string } | null {
  const name = symbol.replace(/\(.*$/, '').trim();
  if (SOCKET_FNS.has(name)) {
    return { ruleId: 'QNX201', hint: `${name}() lives in libsocket on QNX. Add -lsocket to the link line.` };
  }
  for (const [re, ruleId, hint] of SYMBOL_RULES) if (re.test(name)) return { ruleId, hint };
  return null;
}

export function parseQccOutput(output: string): QccDiagnostic[] {
  const out: QccDiagnostic[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line) continue;
    const c = COMPILE.exec(line);
    if (c) {
      const [, file, l, col, sev, message] = c;
      const d: QccDiagnostic = {
        kind: 'compile',
        severity: sev === 'warning' ? 'warning' : sev === 'note' ? 'note' : 'error',
        file,
        line: Number(l),
        ...(col ? { column: Number(col) } : {}),
        message: message ?? '',
        raw: line,
      };
      const h = NO_HEADER.exec(message ?? '');
      const ex = h ? explainHeader(h[1] ?? '') : null;
      const u = !ex ? UNDEF.exec(line) : null;
      const ex2 = ex ?? (u ? explainSymbol(u[2] ?? '') : null);
      const implicit = !ex2 ? /implicit declaration of function '(\w+)'/.exec(message ?? '') : null;
      const ex3 = ex2 ?? (implicit ? explainSymbol(implicit[1] ?? '') : null);
      if (ex3) Object.assign(d, ex3);
      if (u) d.kind = 'link';
      out.push(d);
      continue;
    }
    const u = UNDEF.exec(line);
    if (u) {
      const ex = explainSymbol(u[2] ?? '');
      out.push({
        kind: 'link',
        severity: 'error',
        ...(u[1] ? { file: u[1] } : {}),
        message: `undefined reference to ${u[2]}`,
        ...(ex ?? {}),
        raw: line,
      });
      continue;
    }
    const lib = CANNOT_FIND.exec(line);
    if (lib) {
      const name = lib[1] ?? '';
      const ruleId = name === 'pthread' ? 'QNX102' : name === 'rt' ? 'QNX103' : undefined;
      out.push({
        kind: 'link',
        severity: 'error',
        message: `cannot find -l${name}`,
        ...(ruleId
          ? { ruleId, hint: `lib${name} is part of libc on QNX. Remove -l${name} from the link flags.` }
          : { hint: `lib${name} is not in the QNX SDP. Build it for QNX or drop the dependency.` }),
        raw: line,
      });
    }
  }
  return dedupe(out);
}

function dedupe(list: QccDiagnostic[]): QccDiagnostic[] {
  const seen = new Set<string>();
  return list.filter((d) => {
    const key = `${d.kind}|${d.file ?? ''}|${d.line ?? ''}|${d.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function summarize(diags: QccDiagnostic[]): { errors: number; warnings: number; explained: number } {
  let errors = 0;
  let warnings = 0;
  let explained = 0;
  for (const d of diags) {
    if (d.severity === 'error') errors += 1;
    if (d.severity === 'warning') warnings += 1;
    if (d.ruleId) explained += 1;
  }
  return { errors, warnings, explained };
}
