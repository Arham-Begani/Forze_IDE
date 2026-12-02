/** Types and helpers for forze-rt-probe, the real-time latency probe Forze runs on the target. */

export interface RtProbeResult {
  tool: 'forze-rt-probe';
  os: string;
  cpus: number;
  /** QNX clock period (tick) in ns, from ClockPeriod(); -1 when not on QNX. */
  tick_ns: number;
  policy: string;
  priority: number;
  period_us: number;
  samples: number;
  load_threads: number;
  min_ns: number;
  p50_ns: number;
  p99_ns: number;
  p999_ns: number;
  max_ns: number;
  mean_ns: number;
  buckets_us: number[];
  hist: number[];
}

export interface RtProbeOptions {
  periodUs?: number;
  samples?: number;
  priority?: number;
  loadThreads?: number;
  /** Ask QNX for a finer clock period (ns) before measuring. */
  clockPeriodNs?: number;
}

export const RT_PROBE_NAME = 'forze-rt-probe';

export function rtProbeArgs(o: RtProbeOptions = {}): string[] {
  const a = ['-p', String(o.periodUs ?? 1000), '-n', String(o.samples ?? 5000), '-r', String(o.priority ?? 50)];
  if (o.loadThreads) a.push('-l', String(o.loadThreads));
  if (o.clockPeriodNs) a.push('-c', String(o.clockPeriodNs));
  return a;
}

/** Find and validate the probe's JSON line in command output. */
export function parseRtProbe(output: string): RtProbeResult | null {
  for (const line of output.split(/\r?\n/).reverse()) {
    const t = line.trim();
    if (!t.startsWith('{') || !t.includes('"forze-rt-probe"')) continue;
    try {
      const r = JSON.parse(t) as RtProbeResult;
      if (r.tool !== 'forze-rt-probe' || !Array.isArray(r.hist) || !Array.isArray(r.buckets_us)) return null;
      if (r.hist.length !== r.buckets_us.length + 1) return null;
      return r;
    } catch {
      return null;
    }
  }
  return null;
}

export function formatUs(ns: number): string {
  const us = ns / 1000;
  return us >= 100 ? `${Math.round(us)} µs` : `${us.toFixed(1)} µs`;
}

/** Bucket labels matching r.hist, e.g. "≤5 µs", "5–10 µs", ">10000 µs". */
export function bucketLabels(r: RtProbeResult): string[] {
  const labels: string[] = [];
  r.buckets_us.forEach((b, i) => labels.push(i === 0 ? `≤${b} µs` : `${r.buckets_us[i - 1]}–${b} µs`));
  labels.push(`>${r.buckets_us[r.buckets_us.length - 1]} µs`);
  return labels;
}

/** Short verdict used in the IDE and the CLI. */
export function verdict(r: RtProbeResult): string {
  const p999 = r.p999_ns / 1000;
  const budget = r.period_us;
  const pct = (p999 / budget) * 100;
  return `${r.samples} wake-ups every ${r.period_us} µs at ${r.policy} priority ${r.priority}` +
    (r.load_threads ? ` with ${r.load_threads} busy load thread${r.load_threads > 1 ? 's' : ''}` : '') +
    `: p99.9 latency ${formatUs(r.p999_ns)} (${pct.toFixed(1)}% of the period), worst ${formatUs(r.max_ns)}.`;
}
