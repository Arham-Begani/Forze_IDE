import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { QnxArch, RtProbeResult } from '@forze/qnx';

/** Settings and recent results for the QNX Studio page. */
export interface RtRun {
  id: string;
  label: string;
  at: number;
  result: RtProbeResult;
}

interface QnxState {
  sdpDir: string;
  arch: QnxArch;
  host: string;
  port: number;
  user: string;
  runs: RtRun[];
  set: (patch: Partial<Pick<QnxState, 'sdpDir' | 'arch' | 'host' | 'port' | 'user'>>) => void;
  addRun: (run: RtRun) => void;
  clearRuns: () => void;
}

export const useQnx = create<QnxState>()(
  persist(
    (set) => ({
      sdpDir: '~/qnx800',
      arch: 'x86_64',
      host: '',
      port: 22,
      user: 'root',
      runs: [],
      set: (patch) => set(patch),
      addRun: (run) => set((s) => ({ runs: [run, ...s.runs].slice(0, 6) })),
      clearRuns: () => set({ runs: [] }),
    }),
    { name: 'forze-qnx-studio' },
  ),
);
