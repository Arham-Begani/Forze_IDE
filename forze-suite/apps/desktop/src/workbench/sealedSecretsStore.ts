/**
 * Sealed Secrets runtime: one vault per open workspace, the on/off switch, and
 * the outbound ledger shown in the status bar. The vault lives only in memory
 * and is cleared when the workspace changes or the app closes.
 */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { SecretVault, type LedgerEntry, type SealedItem } from '../lib/sealedSecrets';
import { useProject } from './projectStore';

const MAX_LEDGER = 200;

export const vault = new SecretVault();

interface SealedSecretsState {
  /** Seal outbound agent context (default on). */
  enabled: boolean;
  /** Most recent outbound calls, newest first (kinds, files and sizes only). */
  ledger: LedgerEntry[];
  /** Total occurrences sealed this session. */
  sealedCount: number;
  /** Values restored locally by agent writes and commands this session. */
  restoredCount: number;
  setEnabled: (on: boolean) => void;
  recordCall: (provider: string, payload: string, sealed: SealedItem[]) => void;
  noteRestored: (n: number) => void;
  reset: () => void;
}

export const useSealedSecrets = create<SealedSecretsState>()(
  persist(
    (set) => ({
      enabled: true,
      ledger: [],
      sealedCount: 0,
      restoredCount: 0,
      setEnabled: (enabled) => set({ enabled }),
      recordCall: (provider, payload, sealed) => {
        const entry = vault.record(provider, payload, sealed);
        vault.ledger.length = 0; // the store owns history; the vault keeps values only
        set((s) => ({
          ledger: [entry, ...s.ledger].slice(0, MAX_LEDGER),
          sealedCount: s.sealedCount + sealed.length,
        }));
      },
      noteRestored: (n) => n > 0 && set((s) => ({ restoredCount: s.restoredCount + n })),
      reset: () => {
        vault.clear();
        set({ ledger: [], sealedCount: 0, restoredCount: 0 });
      },
    }),
    { name: 'forze.sealedSecrets.v1', partialize: (s) => ({ enabled: s.enabled }) },
  ),
);

// A new workspace starts with an empty vault and ledger.
let lastRoot = useProject.getState().workspaceRoot;
useProject.subscribe((s) => {
  if (s.workspaceRoot !== lastRoot) {
    lastRoot = s.workspaceRoot;
    useSealedSecrets.getState().reset();
  }
});

/** Whether outbound sealing is on right now. */
export function sealingOn(): boolean {
  return useSealedSecrets.getState().enabled;
}
