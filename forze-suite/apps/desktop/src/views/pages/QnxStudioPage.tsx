import {
  analyzeProject,
  applyRewrites,
  addLibSocket,
  bucketLabels,
  classify,
  deployAndRun,
  extractCode,
  formatUs,
  inSdp,
  makeBuildPlan,
  MISSING_LIBSOCKET,
  parsePidin,
  parseQccOutput,
  parseQccVersion,
  parseRtProbe,
  parseSdpEnv,
  parseSlog2,
  parseUname,
  portingPrompt,
  qccBuildPlan,
  rtProbeArgs,
  splitProbe,
  sshCommand,
  summarize,
  summarizeProcesses,
  TARGET_PROBE_SCRIPT,
  VARIANTS,
  verdict,
  type Finding,
  type PortReport,
  type QccDiagnostic,
  type QnxArch,
  type QnxTarget,
  type RtProbeResult,
  type SourceFile,
} from '@forze/qnx';
import rtProbeSource from '@forze/qnx/assets/forze-rt-probe.c?raw';
import { Activity, Cpu, Hammer, Play, Radar, ScanSearch, Sparkles, Wand2 } from 'lucide-react';
import { useCallback, useMemo, useState } from 'react';
import { generateText } from '../../lib/ai';
import { runCommand, type CommandResult } from '../../lib/exec';
import { createDir, joinPath, readDir, readFile, writeFile } from '../../lib/fs';
import { computeLineDiff } from '../../lib/lineDiff';
import { openFile } from '../../workbench/actions';
import { useProject } from '../../workbench/projectStore';
import { useQnx } from '../../workbench/qnxStore';
import { useReveal } from '../../workbench/reveal';

type Tab = 'port' | 'build' | 'target' | 'rt';

const SKIP = new Set(['.git', 'node_modules', 'build', 'dist', 'target', '.forze', 'out']);

async function collectSources(root: string, limit = 2000): Promise<SourceFile[]> {
  const out: SourceFile[] = [];
  const visit = async (dir: string): Promise<void> => {
    if (out.length >= limit) return;
    const entries = await readDir(dir);
    for (const e of entries) {
      if (out.length >= limit) return;
      if (e.is_dir) {
        if (!SKIP.has(e.name) && !e.name.startsWith('.')) await visit(e.path);
        continue;
      }
      const rel = e.path.slice(root.length).replace(/^[\\/]+/, '').split('\\').join('/');
      if (!classify(rel) || e.size > 2_000_000) continue;
      out.push({ path: rel, text: await readFile(e.path) });
    }
  };
  await visit(root);
  return out;
}

function useBusy() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = useCallback(async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }, []);
  return { busy, error, run, setError };
}

/**
 * QNX Studio — port, build, deploy and measure QNX OS 8.0 software from Forze.
 * All analysis comes from @forze/qnx (the same engine as the forze-qnx CLI);
 * builds and target access go through the host shell (run_command) using the
 * developer's own QNX SDP 8.0 and SSH.
 */
export default function QnxStudioPage(): JSX.Element {
  const [tab, setTab] = useState<Tab>('port');
  const root = useProject((s) => s.workspaceRoot);
  const tabs: Array<{ id: Tab; label: string; icon: typeof Cpu }> = [
    { id: 'port', label: 'Port', icon: ScanSearch },
    { id: 'build', label: 'Build', icon: Hammer },
    { id: 'target', label: 'Target', icon: Radar },
    { id: 'rt', label: 'Real-time', icon: Activity },
  ];
  return (
    <div className="qnx">
      <header className="qnx__head">
        <div className="qnx__title">
          <Cpu size={18} strokeWidth={1.8} />
          <h1>QNX Studio</h1>
          <span className="qnx__badge">QNX OS 8.0</span>
        </div>
        <p className="qnx__sub">
          Port POSIX code to QNX, build it with qcc, run it on a QNX target and measure real-time behaviour, without leaving Forze.
        </p>
        <nav className="qnx__tabs" role="tablist">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`qnx__tab${tab === t.id ? ' is-active' : ''}`}
              onClick={() => setTab(t.id)}
              data-testid={`qnx-tab-${t.id}`}
            >
              <t.icon size={14} strokeWidth={1.8} />
              {t.label}
            </button>
          ))}
        </nav>
      </header>
      {!root ? (
        <div className="qnx__empty">Open a project folder to use QNX Studio.</div>
      ) : (
        <>
          {tab === 'port' && <PortTab root={root} />}
          {tab === 'build' && <BuildTab root={root} />}
          {tab === 'target' && <TargetTab root={root} />}
          {tab === 'rt' && <RtTab root={root} />}
        </>
      )}
    </div>
  );
}

/* ───────────────────────────── Port ───────────────────────────── */

function Readiness({ value }: { value: number }): JSX.Element {
  const tone = value >= 90 ? 'ok' : value >= 60 ? 'warn' : 'danger';
  const r = 30;
  const c = 2 * Math.PI * r;
  return (
    <div className={`qnx-ring qnx-ring--${tone}`} data-testid="qnx-readiness">
      <svg viewBox="0 0 72 72" width="72" height="72" aria-hidden>
        <circle cx="36" cy="36" r={r} className="qnx-ring__track" />
        <circle
          cx="36"
          cy="36"
          r={r}
          className="qnx-ring__value"
          strokeDasharray={`${(value / 100) * c} ${c}`}
          transform="rotate(-90 36 36)"
        />
      </svg>
      <span className="qnx-ring__num">{value}</span>
    </div>
  );
}

function PortTab({ root }: { root: string }): JSX.Element {
  const [files, setFiles] = useState<SourceFile[]>([]);
  const [report, setReport] = useState<PortReport | null>(null);
  const [aiFix, setAiFix] = useState<{ path: string; before: string; after: string } | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const { busy, error, run } = useBusy();
  const reveal = useReveal((s) => s.reveal);

  const scan = () =>
    run('Scanning', async () => {
      const f = await collectSources(root);
      setFiles(f);
      setReport(analyzeProject(f));
    });

  const byFile = useMemo(() => {
    const m = new Map<string, Finding[]>();
    for (const f of report?.findings ?? []) m.set(f.path, [...(m.get(f.path) ?? []), f]);
    return [...m.entries()];
  }, [report]);

  const autoFixable = (report?.findings ?? []).filter((f) => f.replacement !== undefined || f.ruleId === MISSING_LIBSOCKET.id).length;

  const applySafe = () =>
    run('Applying fixes', async () => {
      if (!report) return;
      const changed: string[] = [];
      const next = [...files];
      for (let i = 0; i < next.length; i += 1) {
        const f = next[i] as SourceFile;
        let { text } = applyRewrites(f, report.findings);
        if (report.findings.some((x) => x.ruleId === MISSING_LIBSOCKET.id) && classify(f.path) === 'build' && !/-lsocket/.test(text)) {
          text = addLibSocket({ path: f.path, text }) ?? text;
        }
        if (text !== f.text) {
          await writeFile(joinPath(root, f.path), text);
          next[i] = { path: f.path, text };
          changed.push(f.path);
        }
      }
      setFiles(next);
      setReport(analyzeProject(next));
      setLog((l) => [...l, changed.length ? `Fixed ${changed.join(', ')}` : 'Nothing to fix automatically']);
    });

  const portWithAi = (path: string) =>
    run(`Porting ${path} with Forze AI`, async () => {
      const file = files.find((f) => f.path === path);
      if (!file || !report) return;
      const reply = await generateText(
        portingPrompt({ path, source: file.text, findings: report.findings, arch: VARIANTS[useQnx.getState().arch].label }),
      );
      const code = extractCode(reply);
      if (!code) throw new Error('The model did not return a code block.');
      setAiFix({ path, before: file.text, after: code });
    });

  const acceptAi = () =>
    run('Writing file', async () => {
      if (!aiFix) return;
      await writeFile(joinPath(root, aiFix.path), aiFix.after);
      const next = files.map((f) => (f.path === aiFix.path ? { path: f.path, text: aiFix.after } : f));
      setFiles(next);
      setReport(analyzeProject(next));
      setLog((l) => [...l, `Ported ${aiFix.path}`]);
      setAiFix(null);
    });

  const open = async (f: Finding) => {
    const full = joinPath(root, f.path);
    await openFile(full);
    reveal(full, f.line);
  };

  const diff = aiFix ? computeLineDiff(aiFix.before, aiFix.after) : null;

  return (
    <section className="qnx__body">
      <div className="qnx-card qnx-card--row">
        {report ? <Readiness value={report.readiness} /> : <div className="qnx-ring qnx-ring--idle"><Cpu size={26} /></div>}
        <div className="qnx-card__main">
          <h2>QNX 8.0 readiness</h2>
          <p className="qnx-muted">
            {report
              ? `${report.sourceFiles} source and ${report.buildFiles} build files: ${report.counts.error} errors, ${report.counts.warning} warnings, ${report.counts.info} notes.`
              : 'Scan the open project for Linux-only APIs, missing QNX libraries and host-only build settings.'}
          </p>
          <div className="qnx-actions">
            <button type="button" className="btn-accent" onClick={scan} disabled={!!busy} data-testid="qnx-scan">
              <ScanSearch size={14} /> {report ? 'Rescan' : 'Scan project'}
            </button>
            {report && autoFixable > 0 && (
              <button type="button" className="btn-outline" onClick={applySafe} disabled={!!busy} data-testid="qnx-fix">
                <Wand2 size={14} /> Apply {autoFixable} safe fix{autoFixable > 1 ? 'es' : ''}
              </button>
            )}
          </div>
        </div>
      </div>
      {busy && <div className="qnx-busy">{busy}…</div>}
      {error && <div className="qnx-error">{error}</div>}
      {log.length > 0 && (
        <ul className="qnx-log">
          {log.map((l, i) => (
            <li key={i}>{l}</li>
          ))}
        </ul>
      )}
      {aiFix && diff && (
        <div className="qnx-card">
          <h2>Proposed port of {aiFix.path}</h2>
          <p className="qnx-muted">Review the change before it is written. Lines marked + are new.</p>
          <pre className="qnx-diff">
            {aiFix.after.split('\n').map((line, i) => (
              <span key={i} className={diff.added.has(i + 1) ? 'is-added' : diff.modified.has(i + 1) ? 'is-mod' : ''}>
                {line || ' '}
                {'\n'}
              </span>
            ))}
          </pre>
          <div className="qnx-actions">
            <button type="button" className="btn-accent" onClick={acceptAi} disabled={!!busy}>
              Write file
            </button>
            <button type="button" className="btn-outline" onClick={() => setAiFix(null)}>
              Discard
            </button>
          </div>
        </div>
      )}
      {byFile.map(([path, list]) => (
        <div className="qnx-card" key={path}>
          <div className="qnx-file">
            <code>{path}</code>
            {classify(path) === 'source' && (
              <button type="button" className="btn-outline qnx-ghost" onClick={() => portWithAi(path)} disabled={!!busy} data-testid="qnx-ai-port">
                <Sparkles size={13} /> Port with Forze AI
              </button>
            )}
          </div>
          <ul className="qnx-findings">
            {list.map((f, i) => (
              <li key={i} className={`qnx-finding qnx-finding--${f.severity}`}>
                <button type="button" className="qnx-finding__loc" onClick={() => void open(f)}>
                  {f.ruleId} · line {f.line}
                </button>
                <div>
                  <strong>{f.title}</strong>
                  <code className="qnx-snippet">{f.snippet}</code>
                  <span className="qnx-muted">{f.fix}</span>
                </div>
                {f.replacement !== undefined && <span className="qnx-chip">auto-fix</span>}
              </li>
            ))}
          </ul>
        </div>
      ))}
      {report && report.findings.length === 0 && (
        <div className="qnx-card qnx-ok">No QNX portability problems found. Build it on the Build tab.</div>
      )}
    </section>
  );
}

/* ───────────────────────────── Build ───────────────────────────── */

function SdpFields(): JSX.Element {
  const { sdpDir, arch, set } = useQnx();
  return (
    <div className="qnx-fields">
      <label>
        QNX SDP 8.0 folder
        <input value={sdpDir} onChange={(e) => set({ sdpDir: e.target.value })} spellCheck={false} data-testid="qnx-sdp" />
      </label>
      <label>
        Target
        <select value={arch} onChange={(e) => set({ arch: e.target.value as QnxArch })}>
          {Object.values(VARIANTS).map((v) => (
            <option key={v.arch} value={v.arch}>
              {v.label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

function BuildTab({ root }: { root: string }): JSX.Element {
  const { sdpDir, arch } = useQnx();
  const [toolchain, setToolchain] = useState<string | null>(null);
  const [result, setResult] = useState<{ res: CommandResult; diags: QccDiagnostic[]; command: string } | null>(null);
  const [showLog, setShowLog] = useState(false);
  const { busy, error, run } = useBusy();

  const doctor = () =>
    run('Checking toolchain', async () => {
      const r = await runCommand(inSdp(sdpDir, 'env; echo @@qcc; qcc -V 2>&1'), root, 60_000);
      const [envPart = '', qccPart = ''] = r.stdout.split('@@qcc');
      const env = parseSdpEnv(envPart);
      const qcc = parseQccVersion(qccPart);
      if (!env || !qcc) throw new Error(`QNX SDP not found in ${sdpDir}. ${r.stderr.trim()}`);
      setToolchain(`gcc ${qcc.version} · ${qcc.variants.join(', ')} · ${env.QNX_TARGET}`);
    });

  const build = () =>
    run('Building with qcc', async () => {
      const plan = makeBuildPlan(root, arch);
      const res = await runCommand(inSdp(sdpDir, `${plan.command} 2>&1`), root, 15 * 60_000);
      setResult({ res, diags: parseQccOutput(res.stdout + res.stderr), command: plan.command });
    });

  const s = result ? summarize(result.diags) : null;
  return (
    <section className="qnx__body">
      <div className="qnx-card">
        <h2>Toolchain</h2>
        <SdpFields />
        <div className="qnx-actions">
          <button type="button" className="btn-outline" onClick={doctor} disabled={!!busy} data-testid="qnx-doctor">
            Check toolchain
          </button>
          <button type="button" className="btn-accent" onClick={build} disabled={!!busy} data-testid="qnx-build">
            <Hammer size={14} /> Build for QNX
          </button>
        </div>
        {toolchain && <p className="qnx-ok-line">✓ {toolchain}</p>}
      </div>
      {busy && <div className="qnx-busy">{busy}…</div>}
      {error && <div className="qnx-error">{error}</div>}
      {result && (
        <div className="qnx-card">
          <h2 className={result.res.exit_code === 0 ? 'qnx-ok-line' : 'qnx-bad-line'}>
            {result.res.exit_code === 0 ? 'Build succeeded' : 'Build failed'}
          </h2>
          <code className="qnx-snippet">{result.command}</code>
          {s && (
            <p className="qnx-muted">
              {s.errors} errors, {s.warnings} warnings{s.explained ? `, ${s.explained} explained by Forze` : ''}
            </p>
          )}
          <ul className="qnx-findings">
            {result.diags.map((d, i) => (
              <li key={i} className={`qnx-finding qnx-finding--${d.severity === 'note' ? 'info' : d.severity}`}>
                <span className="qnx-finding__loc">{d.file ? `${d.file.split('/').pop()}${d.line ? `:${d.line}` : ''}` : d.kind}</span>
                <div>
                  <strong>{d.message}</strong>
                  {d.hint && (
                    <span className="qnx-hint">
                      {d.ruleId} · {d.hint}
                    </span>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <button type="button" className="btn-outline qnx-ghost" onClick={() => setShowLog((v) => !v)}>
            {showLog ? 'Hide' : 'Show'} build log
          </button>
          {showLog && <pre className="qnx-term">{result.res.stdout || result.res.stderr}</pre>}
        </div>
      )}
    </section>
  );
}

/* ───────────────────────────── Target ───────────────────────────── */

function TargetFields(): JSX.Element {
  const { host, port, user, set } = useQnx();
  return (
    <div className="qnx-fields">
      <label>
        Target address
        <input value={host} placeholder="192.168.122.50" onChange={(e) => set({ host: e.target.value.trim() })} data-testid="qnx-host" />
      </label>
      <label className="qnx-fields__narrow">
        SSH port
        <input value={port} inputMode="numeric" onChange={(e) => set({ port: Number(e.target.value) || 22 })} data-testid="qnx-port" />
      </label>
      <label className="qnx-fields__narrow">
        User
        <input value={user} onChange={(e) => set({ user: e.target.value.trim() || 'root' })} />
      </label>
    </div>
  );
}

function useTarget(): QnxTarget | null {
  const { host, port, user } = useQnx();
  return host ? { host, port, user } : null;
}

async function runSteps(steps: string[], cwd: string): Promise<string> {
  let out = '';
  for (const s of steps) {
    const r = await runCommand(s, cwd, 10 * 60_000);
    out += r.stdout;
    if (r.exit_code !== 0) throw new Error((r.stderr || r.stdout).trim() || `exit ${r.exit_code}`);
  }
  return out;
}

function TargetTab({ root }: { root: string }): JSX.Element {
  const t = useTarget();
  const [probe, setProbe] = useState<ReturnType<typeof readProbe> | null>(null);
  const [binary, setBinary] = useState('sensor-gateway');
  const [args, setArgs] = useState('');
  const [output, setOutput] = useState('');
  const { busy, error, run } = useBusy();

  const connect = () =>
    run('Reading target', async () => {
      if (!t) throw new Error('Enter the target address first.');
      const r = await runCommand(sshCommand(t, TARGET_PROBE_SCRIPT), root, 60_000);
      if (r.exit_code !== 0 && !r.stdout) throw new Error(r.stderr.trim() || 'ssh failed');
      setProbe(readProbe(r.stdout));
    });

  const deploy = () =>
    run('Deploying', async () => {
      if (!t) throw new Error('Enter the target address first.');
      const steps = deployAndRun(t, joinPath(root, binary), args.split(/\s+/).filter(Boolean));
      // Long-running services: return after a few seconds with what they printed.
      const last = steps.pop() as string;
      await runSteps(steps, root);
      const r = await runCommand(`timeout 6 ${last}; true`, root, 30_000);
      setOutput(r.stdout + r.stderr);
    });

  return (
    <section className="qnx__body">
      <div className="qnx-card">
        <h2>QNX target</h2>
        <TargetFields />
        <div className="qnx-actions">
          <button type="button" className="btn-accent" onClick={connect} disabled={!!busy} data-testid="qnx-connect">
            <Radar size={14} /> Connect and inspect
          </button>
        </div>
      </div>
      {busy && <div className="qnx-busy">{busy}…</div>}
      {error && <div className="qnx-error">{error}</div>}
      {probe && (
        <>
          <div className="qnx-stats">
            <Stat label="OS" value={probe.uname ? `${probe.uname.sysname} ${probe.uname.release}` : '—'} />
            <Stat label="CPU" value={probe.uname?.machine || '—'} />
            <Stat label="Processes" value={String(probe.procs.length)} />
            <Stat label="Threads" value={String(probe.procs.reduce((n, p) => n + p.threads, 0))} />
          </div>
          <div className="qnx-grid2">
            <div className="qnx-card">
              <h2>Processes (pidin)</h2>
              <table className="qnx-table">
                <thead>
                  <tr>
                    <th>pid</th>
                    <th>name</th>
                    <th>thr</th>
                    <th>top prio</th>
                  </tr>
                </thead>
                <tbody>
                  {probe.procs.slice(0, 14).map((p) => (
                    <tr key={p.pid}>
                      <td>{p.pid}</td>
                      <td>{p.name}</td>
                      <td>{p.threads}</td>
                      <td>{p.maxPriority}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="qnx-card">
              <h2>System log (slog2info)</h2>
              <pre className="qnx-term qnx-term--short">
                {probe.logs.slice(-16).map((l) => `${l.time}  ${l.severityName.padEnd(8)} ${l.source}  ${l.message}`).join('\n') || 'No entries'}
              </pre>
            </div>
          </div>
        </>
      )}
      <div className="qnx-card">
        <h2>Deploy and run</h2>
        <div className="qnx-fields">
          <label>
            Binary (relative to the project)
            <input value={binary} onChange={(e) => setBinary(e.target.value)} data-testid="qnx-binary" />
          </label>
          <label>
            Arguments
            <input value={args} onChange={(e) => setArgs(e.target.value)} />
          </label>
        </div>
        <div className="qnx-actions">
          <button type="button" className="btn-accent" onClick={deploy} disabled={!!busy || !t} data-testid="qnx-deploy">
            <Play size={14} /> Copy to target and run
          </button>
        </div>
        {output && <pre className="qnx-term">{output}</pre>}
      </div>
    </section>
  );
}

function readProbe(stdout: string) {
  const s = splitProbe(stdout);
  return {
    uname: parseUname(s.uname ?? ''),
    procs: summarizeProcesses(parsePidin(s.pidin ?? '')),
    logs: parseSlog2(s.slog2 ?? ''),
  };
}

function Stat({ label, value }: { label: string; value: string }): JSX.Element {
  return (
    <div className="qnx-stat">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

/* ───────────────────────────── Real-time ───────────────────────────── */

function Histogram({ r }: { r: RtProbeResult }): JSX.Element {
  const labels = bucketLabels(r);
  const max = Math.max(1, ...r.hist);
  return (
    <div className="qnx-hist" role="img" aria-label="Wake-up latency histogram">
      {r.hist.map((n, i) =>
        n === 0 && i > 3 ? null : (
          <div className="qnx-hist__row" key={i}>
            <span className="qnx-hist__label">{labels[i]}</span>
            <span className="qnx-hist__bar">
              <span style={{ width: `${(Math.log10(n + 1) / Math.log10(max + 1)) * 100}%` }} />
            </span>
            <span className="qnx-hist__n">{n}</span>
          </div>
        ),
      )}
    </div>
  );
}

function RtTab({ root }: { root: string }): JSX.Element {
  const { sdpDir, arch, runs, addRun, clearRuns } = useQnx();
  const t = useTarget();
  const [periodUs, setPeriodUs] = useState(1000);
  const [samples, setSamples] = useState(5000);
  const [load, setLoad] = useState(0);
  const [clockNs, setClockNs] = useState(0);
  const { busy, error, run } = useBusy();

  const measure = () =>
    run('Building and running forze-rt-probe on the target', async () => {
      if (!t) throw new Error('Set the target address on the Target tab first.');
      const dir = joinPath(root, '.forze', 'qnx');
      await createDir(dir).catch(() => undefined);
      const src = joinPath(dir, 'forze-rt-probe.c');
      const bin = joinPath(dir, 'forze-rt-probe');
      await writeFile(src, rtProbeSource);
      const b = await runCommand(inSdp(sdpDir, `${qccBuildPlan([src], bin, arch).command} 2>&1`), root, 5 * 60_000);
      if (b.exit_code !== 0) throw new Error(b.stdout || b.stderr);
      const out = await runSteps(
        deployAndRun(t, bin, rtProbeArgs({ periodUs, samples, loadThreads: load, clockPeriodNs: clockNs || undefined })),
        root,
      );
      const result = parseRtProbe(out);
      if (!result) throw new Error(`Unexpected probe output: ${out.slice(0, 300)}`);
      const label = `${load ? `${load} load threads` : 'idle'}${clockNs ? ` · tick ${clockNs / 1000} µs` : ''}`;
      addRun({ id: String(Date.now()), label, at: Date.now(), result });
    });

  return (
    <section className="qnx__body">
      <div className="qnx-card">
        <h2>Real-time latency probe</h2>
        <p className="qnx-muted">
          Forze compiles forze-rt-probe with qcc, copies it to the target and runs a SCHED_FIFO thread that wakes on a fixed period. It
          measures how late each wake-up is, optionally with busy lower-priority threads competing for the CPU.
        </p>
        <div className="qnx-fields">
          <label className="qnx-fields__narrow">
            Period (µs)
            <input value={periodUs} inputMode="numeric" onChange={(e) => setPeriodUs(Number(e.target.value) || 1000)} />
          </label>
          <label className="qnx-fields__narrow">
            Samples
            <input value={samples} inputMode="numeric" onChange={(e) => setSamples(Number(e.target.value) || 5000)} />
          </label>
          <label className="qnx-fields__narrow">
            Load threads
            <input value={load} inputMode="numeric" onChange={(e) => setLoad(Number(e.target.value) || 0)} data-testid="qnx-load" />
          </label>
          <label className="qnx-fields__narrow">
            Clock period (ns, optional)
            <input value={clockNs || ''} placeholder="default" inputMode="numeric" onChange={(e) => setClockNs(Number(e.target.value) || 0)} />
          </label>
        </div>
        <div className="qnx-actions">
          <button type="button" className="btn-accent" onClick={measure} disabled={!!busy || !t} data-testid="qnx-rt-run">
            <Activity size={14} /> Measure on target
          </button>
          {runs.length > 0 && (
            <button type="button" className="btn-outline qnx-ghost" onClick={clearRuns}>
              Clear runs
            </button>
          )}
        </div>
      </div>
      {busy && <div className="qnx-busy">{busy}…</div>}
      {error && <div className="qnx-error">{error}</div>}
      <div className="qnx-grid2">
        {runs.map((r) => (
          <div className="qnx-card" key={r.id} data-testid="qnx-rt-result">
            <h2>
              {r.result.os} · {r.label}
            </h2>
            <div className="qnx-stats qnx-stats--tight">
              <Stat label="median" value={formatUs(r.result.p50_ns)} />
              <Stat label="p99.9" value={formatUs(r.result.p999_ns)} />
              <Stat label="worst" value={formatUs(r.result.max_ns)} />
              <Stat label="tick" value={r.result.tick_ns > 0 ? `${r.result.tick_ns / 1000} µs` : '—'} />
            </div>
            <Histogram r={r.result} />
            <p className="qnx-muted">{verdict(r.result)}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
