import type { Finding } from './analyze.ts';
import type { QccDiagnostic } from './diagnostics.ts';

/**
 * Build the prompt Forze's agent uses to port code to QNX 8.0. The prompt
 * carries the deterministic findings so the model fixes the real problems
 * and keeps the change minimal and reviewable.
 */
export function portingPrompt(input: {
  path: string;
  source: string;
  findings: Finding[];
  diagnostics?: QccDiagnostic[];
  arch: string;
}): string {
  const lines = [
    `You are porting a POSIX C/C++ file to QNX OS 8.0 (QNX SDP 8.0, qcc, target ${input.arch}).`,
    'Rules:',
    '- Keep behaviour identical on Linux: put QNX code under #ifdef __QNX__ with the original code in #else when the APIs differ.',
    '- Prefer POSIX APIs available on both systems; use QNX-native APIs (ionotify, pulses, ThreadCtl, ClockCycles, SYSPAGE_ENTRY) only where POSIX has no equivalent.',
    '- Do not reformat or rename anything you do not need to touch.',
    '- Return only the complete new file inside one fenced code block.',
    '',
    `File: ${input.path}`,
    '',
    'Problems found by Forze QNX analysis:',
  ];
  for (const f of input.findings.filter((x) => x.path === input.path)) {
    lines.push(`- ${f.ruleId} line ${f.line}: ${f.title}. ${f.why} Fix: ${f.fix}`);
  }
  for (const d of input.diagnostics ?? []) {
    if (d.file && !d.file.endsWith(input.path)) continue;
    lines.push(`- qcc ${d.severity}${d.line ? ` line ${d.line}` : ''}: ${d.message}${d.hint ? ` (${d.hint})` : ''}`);
  }
  lines.push('', '```c', input.source, '```');
  return lines.join('\n');
}

/** Pull the first fenced code block out of a model reply. */
export function extractCode(reply: string): string | null {
  const m = /```[\w+]*\n([\s\S]*?)```/.exec(reply);
  return m ? (m[1] ?? '').replace(/\n$/, '') + '\n' : null;
}
