/**
 * Dev-only autopilot for recording the QNX Studio demo film.
 *
 * Runs only under `vite dev` with `?demo=qnx` in the URL. It does nothing a
 * user couldn't: it moves a visible pointer to the real QNX Studio buttons and
 * clicks them, so every result on screen comes from the real toolchain and the
 * real QNX target. Timestamps of each beat are appended to a marks file through
 * the app's own command bridge, so captions can be synced afterwards.
 *
 * URL params: demoRoot (project folder), demoHost (QNX target IP),
 * demoSdp (SDP dir), demoMarks (file for beat timestamps).
 */
import { runCommand } from '../lib/exec';
import { useOnboarding } from '../shell/OnboardingWizard';
import { useProject } from '../workbench/projectStore';
import { useQnx } from '../workbench/qnxStore';
import { useWorkbench } from '../workbench/store';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

let pointer: HTMLDivElement | null = null;
let t0 = 0;
let marksFile = '';
let lastMark = 0;

function ensurePointer(): HTMLDivElement {
  if (pointer) return pointer;
  const p = document.createElement('div');
  p.setAttribute('aria-hidden', 'true');
  Object.assign(p.style, {
    position: 'fixed',
    left: '50%',
    top: '50%',
    width: '22px',
    height: '22px',
    marginLeft: '-11px',
    marginTop: '-11px',
    borderRadius: '50%',
    background: 'rgba(129, 140, 248, 0.35)',
    border: '2px solid rgba(165, 180, 252, 0.95)',
    boxShadow: '0 0 18px rgba(129, 140, 248, 0.6)',
    zIndex: '2147483647',
    pointerEvents: 'none',
    transition: 'left 700ms cubic-bezier(.2,.8,.2,1), top 700ms cubic-bezier(.2,.8,.2,1), transform 150ms',
  } as CSSStyleDeclaration);
  document.body.appendChild(p);
  pointer = p;
  return p;
}

/** Mark a beat, first waiting until the previous beat has been on screen for at least `minMs`
 * (so each spoken line has its footage). */
async function mark(name: string, minMs = 0): Promise<void> {
  const wait = lastMark + minMs - performance.now();
  if (wait > 0) await sleep(wait);
  lastMark = performance.now();
  const t = ((performance.now() - t0) / 1000).toFixed(2);
  console.info(`[demo] ${t}s ${name}`);
  if (marksFile) await runCommand(`printf '%s %s %s\\n' "$(date +%s.%N)" ${t} ${shq(name)} >> ${shq(marksFile)}`).catch(() => undefined);
}

async function waitFor<T>(fn: () => T | null | undefined | false, timeoutMs = 60_000, every = 150): Promise<T | null> {
  const end = performance.now() + timeoutMs;
  while (performance.now() < end) {
    const v = fn();
    if (v) return v;
    await sleep(every);
  }
  return null;
}

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function moveTo(el: HTMLElement): Promise<void> {
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  await sleep(350);
  const r = el.getBoundingClientRect();
  const p = ensurePointer();
  p.style.left = `${r.left + r.width / 2}px`;
  p.style.top = `${r.top + r.height / 2}px`;
  await sleep(800);
}

async function click(id: string): Promise<HTMLElement | null> {
  const el = await waitFor(() => byTestId(id), 20_000);
  if (!el) {
    console.warn(`[demo] missing ${id}`);
    return null;
  }
  await moveTo(el);
  const p = ensurePointer();
  p.style.transform = 'scale(0.7)';
  await sleep(140);
  el.click();
  p.style.transform = 'scale(1)';
  return el;
}

/** Click a button, then wait until the page is no longer busy. */
async function clickAndSettle(id: string, timeoutMs = 120_000): Promise<void> {
  const el = await click(id);
  if (!el) return;
  await sleep(400);
  await waitFor(() => !(byTestId(id) as HTMLButtonElement | null)?.disabled, timeoutMs, 250);
  await sleep(300);
}

async function typeInto(id: string, value: string): Promise<void> {
  const el = await waitFor(() => byTestId(id) as HTMLInputElement | null, 10_000);
  if (!el) return;
  await moveTo(el);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  await sleep(500);
}

async function scrollPage(px: number): Promise<void> {
  let el: HTMLElement | null = document.querySelector<HTMLElement>('.qnx');
  while (el && !(el.scrollHeight > el.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
  (el ?? document.scrollingElement)?.scrollBy({ top: px, behavior: 'smooth' });
  await sleep(900);
}

export async function runQnxAutopilot(params: URLSearchParams): Promise<void> {
  const root = params.get('demoRoot');
  const host = params.get('demoHost') ?? '';
  const sdp = params.get('demoSdp') ?? '~/qnx800';
  marksFile = params.get('demoMarks') ?? '';
  // The persisted onboarding store hydrates before main.tsx runs, so close the wizard here.
  useOnboarding.getState().markComplete();
  if (root) useProject.getState().setWorkspace(root);
  useQnx.getState().set({ host, sdpDir: sdp, arch: 'x86_64', user: 'root', port: 22 });
  useQnx.getState().clearRuns();

  await sleep(2500);
  t0 = performance.now();
  // Tell the recorder the app is up, then wait until it is recording.
  await mark('ready');
  if (marksFile) {
    for (let i = 0; i < 60; i += 1) {
      const r = await runCommand(`test -f ${shq(`${marksFile}.go`)} && echo go`).catch(() => null);
      if (r?.stdout.includes('go')) break;
      await sleep(500);
    }
    await sleep(1200);
  }
  await mark('start');
  useWorkbench.getState().openPage('qnx');
  await waitFor(() => byTestId('qnx-scan'), 20_000);
  await sleep(1800);

  // 1. Port
  await mark('port:scan', 6500);
  await clickAndSettle('qnx-scan');
  await sleep(4500);
  await scrollPage(260);
  await sleep(2500);
  await scrollPage(-260);
  await mark('port:fix', 16000);
  await clickAndSettle('qnx-fix');
  await sleep(3500);

  // 2. Build
  await click('qnx-tab-build');
  await sleep(1200);
  await mark('build:doctor', 14500);
  await clickAndSettle('qnx-doctor');
  await sleep(3000);
  await mark('build:build', 10000);
  await clickAndSettle('qnx-build', 180_000);
  await sleep(4500);
  await scrollPage(300);
  await sleep(2500);

  // 3. Target
  await click('qnx-tab-target');
  await sleep(1200);
  await mark('target:connect', 10000);
  await clickAndSettle('qnx-connect', 60_000);
  await sleep(3000);
  await scrollPage(320);
  await sleep(3000);
  await scrollPage(-320);

  // 4. Real-time
  await click('qnx-tab-rt');
  await sleep(1200);
  await typeInto('qnx-load', '0');
  await mark('rt:idle', 15000);
  await clickAndSettle('qnx-rt-run', 240_000);
  await sleep(4000);
  await typeInto('qnx-load', '2');
  await mark('rt:load', 14000);
  await clickAndSettle('qnx-rt-run', 240_000);
  await sleep(3000);
  await scrollPage(280);
  await sleep(4000);
  await mark('end', 12000);
  if (marksFile) await runCommand(`touch ${shq(`${marksFile}.done`)}`).catch(() => undefined);
}

export function maybeStartQnxAutopilot(): void {
  if (!import.meta.env.DEV) return;
  const params = new URLSearchParams(window.location.search);
  if (params.get('demo') !== 'qnx') return;
  void runQnxAutopilot(params).catch((e) => console.error('[demo] failed', e));
}
