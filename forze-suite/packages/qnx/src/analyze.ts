import { MISSING_LIBSOCKET, RULES, SOCKET_SYMBOLS, type FileKind, type Severity } from './rules.ts';

export interface SourceFile {
  /** Path relative to the project root, using forward slashes. */
  path: string;
  text: string;
}

export interface Finding {
  ruleId: string;
  title: string;
  severity: Severity;
  path: string;
  /** 1-based line and column. */
  line: number;
  column: number;
  snippet: string;
  why: string;
  fix: string;
  /** Present when Forze can rewrite the line mechanically. */
  replacement?: string;
}

export interface PortReport {
  files: number;
  sourceFiles: number;
  buildFiles: number;
  findings: Finding[];
  counts: Record<Severity, number>;
  /** 0–100: how close the project is to building for QNX 8.0 unchanged. */
  readiness: number;
}

const SOURCE_EXT = /\.(?:c|h|cc|cpp|cxx|hpp|hh|hxx|ipp|inl)$/i;
const BUILD_NAME = /(?:^|\/)(?:Makefile|GNUmakefile|makefile|CMakeLists\.txt|meson\.build|common\.mk)$|\.(?:mk|cmake)$/;

export function classify(path: string): FileKind | null {
  if (SOURCE_EXT.test(path)) return 'source';
  if (BUILD_NAME.test(path)) return 'build';
  return null;
}

/**
 * Blank out comments (and the contents of string literals in source files)
 * while keeping line and column positions stable, so rules don't fire on
 * commented-out code. Path strings are kept because QNX005 needs them.
 */
export function stripComments(text: string, kind: FileKind): string {
  if (kind === 'build') {
    return text
      .split('\n')
      .map((l) => {
        const i = l.indexOf('#');
        return i >= 0 ? l.slice(0, i) + ' '.repeat(l.length - i) : l;
      })
      .join('\n');
  }
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'str' | 'chr' = 'code';
  while (i < text.length) {
    const c = text[i] as string;
    const n = text[i + 1];
    if (state === 'code') {
      if (c === '/' && n === '/') {
        state = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '/' && n === '*') {
        state = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (c === '"') state = 'str';
      else if (c === "'") state = 'chr';
      out += c;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (c === '\n') {
        state = 'code';
        out += c;
      } else out += ' ';
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (c === '*' && n === '/') {
        state = 'code';
        out += '  ';
        i += 2;
        continue;
      }
      out += c === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    // inside a string or char literal: keep text, honour escapes
    if (c === '\\' && n !== undefined) {
      out += c + n;
      i += 2;
      continue;
    }
    if ((state === 'str' && c === '"') || (state === 'chr' && c === "'") || c === '\n') state = 'code';
    out += c;
    i += 1;
  }
  return out;
}

type Branch = 'qnx' | 'not-qnx' | 'unknown';

const QNX_MACRO = /__QNX__|__QNXNTO__/;

function classifyCondition(directive: string, cond: string): Branch {
  const c = cond.trim();
  if (directive === 'ifdef') return QNX_MACRO.test(c) ? 'qnx' : c === '__linux__' ? 'not-qnx' : 'unknown';
  if (directive === 'ifndef') return QNX_MACRO.test(c) ? 'not-qnx' : c === '__linux__' ? 'qnx' : 'unknown';
  // #if / #elif expressions
  if (/^!\s*defined\s*\(?\s*(?:__QNX__|__QNXNTO__)\s*\)?$/.test(c)) return 'not-qnx';
  if (/^defined\s*\(?\s*(?:__QNX__|__QNXNTO__)\s*\)?$/.test(c)) return 'qnx';
  if (/^defined\s*\(?\s*__linux__\s*\)?$/.test(c) || /^__linux__$/.test(c)) return 'not-qnx';
  return 'unknown';
}

/**
 * For each line, decide whether a QNX build compiles it. Lines in branches
 * that only Linux takes (#ifdef __linux__, the #else of #ifdef __QNX__) are
 * skipped, so a ported file that keeps its Linux path is not flagged.
 */
export function qnxActiveLines(lines: string[]): boolean[] {
  const active: boolean[] = [];
  // Each frame: is this branch compiled on QNX, did an earlier branch already win.
  const stack: Array<{ on: boolean; taken: 'yes' | 'no' | 'maybe'; parentOn: boolean }> = [];
  const isOn = () => (stack.length ? (stack[stack.length - 1] as { on: boolean }).on : true);
  for (const line of lines) {
    const m = /^\s*#\s*(ifdef|ifndef|if|elif|else|endif)\b\s*(.*)$/.exec(line);
    if (!m) {
      active.push(isOn());
      continue;
    }
    const [, dir = '', cond = ''] = m;
    if (dir === 'ifdef' || dir === 'ifndef' || dir === 'if') {
      const parentOn = isOn();
      const b = classifyCondition(dir, cond);
      stack.push({ on: parentOn && b !== 'not-qnx', taken: b === 'qnx' ? 'yes' : b === 'not-qnx' ? 'no' : 'maybe', parentOn });
    } else if (dir === 'elif') {
      const top = stack[stack.length - 1];
      if (top) {
        const b = classifyCondition('if', cond);
        top.on = top.parentOn && top.taken !== 'yes' && b !== 'not-qnx';
        if (b === 'qnx' && top.taken === 'no') top.taken = 'yes';
        else if (b !== 'not-qnx') top.taken = 'maybe';
      }
    } else if (dir === 'else') {
      const top = stack[stack.length - 1];
      if (top) top.on = top.parentOn && top.taken !== 'yes';
    } else if (dir === 'endif') {
      stack.pop();
    }
    active.push(isOn());
  }
  return active;
}

export function analyzeFile(file: SourceFile): Finding[] {
  const kind = classify(file.path);
  if (!kind) return [];
  const rawLines = file.text.split('\n');
  const lines = stripComments(file.text, kind).split('\n');
  const onQnx = kind === 'source' ? qnxActiveLines(lines) : lines.map(() => true);
  const findings: Finding[] = [];
  const isCMake = /CMakeLists\.txt$|\.cmake$/.test(file.path);
  lines.forEach((line, idx) => {
    if (!onQnx[idx]) return;
    for (const rule of RULES) {
      if (rule.kind !== kind) continue;
      if (rule.id === 'QNX104' && !isCMake) continue;
      if (rule.id === 'QNX104' && /CMAKE_SYSTEM_NAME\s+QNX/i.test(file.text)) continue;
      const m = rule.pattern.exec(line);
      if (!m) continue;
      const raw = rawLines[idx] ?? line;
      const replacement = rule.rewrite ? rule.rewrite(raw) : undefined;
      findings.push({
        ruleId: rule.id,
        title: rule.title,
        severity: rule.severity,
        path: file.path,
        line: idx + 1,
        column: (m.index ?? 0) + 1,
        snippet: raw.trim(),
        why: rule.why,
        fix: rule.fix,
        ...(replacement !== undefined && replacement !== raw ? { replacement } : {}),
      });
    }
  });
  return findings;
}

const SEVERITY_WEIGHT: Record<Severity, number> = { error: 10, warning: 3, info: 1 };

export function analyzeProject(files: SourceFile[]): PortReport {
  const findings: Finding[] = [];
  let sourceFiles = 0;
  let buildFiles = 0;
  let firstSocketUse: { path: string; line: number; column: number; snippet: string } | null = null;
  let linksSocket = false;
  const buildPaths: string[] = [];

  for (const file of files) {
    const kind = classify(file.path);
    if (kind === 'source') sourceFiles += 1;
    if (kind === 'build') {
      buildFiles += 1;
      buildPaths.push(file.path);
      if (/(?:^|\s)-lsocket\b|\bsocket\b\s*\)/.test(stripComments(file.text, 'build'))) linksSocket = true;
    }
    findings.push(...analyzeFile(file));
    if (kind === 'source' && !firstSocketUse) {
      const lines = stripComments(file.text, 'source').split('\n');
      const on = qnxActiveLines(lines);
      for (let i = 0; i < lines.length; i += 1) {
        if (!on[i]) continue;
        const m = SOCKET_SYMBOLS.exec(lines[i] ?? '');
        if (m) {
          firstSocketUse = {
            path: file.path,
            line: i + 1,
            column: (m.index ?? 0) + 1,
            snippet: (file.text.split('\n')[i] ?? '').trim(),
          };
          break;
        }
      }
    }
  }

  if (firstSocketUse && buildFiles > 0 && !linksSocket) {
    findings.push({
      ruleId: MISSING_LIBSOCKET.id,
      title: MISSING_LIBSOCKET.title,
      severity: MISSING_LIBSOCKET.severity,
      ...firstSocketUse,
      why: MISSING_LIBSOCKET.why,
      fix: `${MISSING_LIBSOCKET.fix} Build files checked: ${buildPaths.join(', ')}.`,
    });
  }

  findings.sort(
    (a, b) =>
      SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity] ||
      a.path.localeCompare(b.path) ||
      a.line - b.line,
  );

  const counts: Record<Severity, number> = { error: 0, warning: 0, info: 0 };
  // Score distinct problems, not occurrences: ten epoll calls are one port job.
  const distinct = new Map<string, Severity>();
  for (const f of findings) {
    counts[f.severity] += 1;
    distinct.set(f.ruleId, f.severity);
  }
  let penalty = 0;
  for (const sev of distinct.values()) penalty += SEVERITY_WEIGHT[sev];
  const readiness = Math.max(0, Math.min(100, Math.round(100 - penalty)));
  return { files: files.length, sourceFiles, buildFiles, findings, counts, readiness };
}

/**
 * Apply every mechanical rewrite for one file. Returns the new text and the
 * findings that were fixed.
 */
export function applyRewrites(file: SourceFile, findings: Finding[]): { text: string; applied: Finding[] } {
  const lines = file.text.split('\n');
  const original = [...lines];
  const applied: Finding[] = [];
  for (const f of findings) {
    if (f.path !== file.path || f.replacement === undefined) continue;
    const rule = RULES.find((r) => r.id === f.ruleId);
    const current = lines[f.line - 1];
    // Only touch lines that still match what was analysed (several rules may share a line).
    if (!rule?.rewrite || current === undefined || (original[f.line - 1] ?? '').trim() !== f.snippet) continue;
    const next = rule.rewrite(current);
    if (next === current) continue;
    lines[f.line - 1] = next;
    applied.push(f);
  }
  return { text: lines.join('\n'), applied };
}

/** Add `-lsocket` to the first LDLIBS / LDFLAGS / target_link_libraries line. */
export function addLibSocket(file: SourceFile): string | null {
  const lines = file.text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i] ?? '';
    if (/^\s*(?:LDLIBS|LIBS|LDFLAGS)\s*[+:?]?=/.test(l)) {
      lines[i] = `${l.replace(/\s+$/, '')} -lsocket`;
      return lines.join('\n');
    }
    const m = /^(\s*target_link_libraries\s*\(\s*[\w-]+)(.*)$/.exec(l);
    if (m) {
      lines[i] = `${m[1]} socket${m[2]}`;
      return lines.join('\n');
    }
  }
  if (/Makefile$|\.mk$/.test(file.path)) return `${file.text.replace(/\n*$/, '')}\nLDLIBS += -lsocket\n`;
  return null;
}
