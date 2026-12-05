/**
 * Sealed Secrets at the provider boundary: seal a whole outbound request
 * (system prompt and every message) and unseal what an agent hands back to a
 * local tool. Pure functions over a SecretVault, so they're unit-testable and
 * the scorer can drive them without React or Tauri.
 */
import type { SealedItem, SecretVault } from './sealedSecrets';

/** Structural copy of @forze/agents' Message, so this file stays dependency-free. */
export interface OutboundMessage {
  id: string;
  role: 'system' | 'user' | 'assistant';
  content: string;
  createdAt: number;
}

export interface SealedRequest<M extends OutboundMessage> {
  system: string | undefined;
  messages: M[];
  /** Every occurrence sealed in this request (placeholders only, never values). */
  sealed: SealedItem[];
  /** Exact text that will leave the machine, for the ledger's byte count. */
  payload: string;
}

/** Seal everything about to be sent to a model provider. */
export function sealRequest<M extends OutboundMessage>(
  vault: SecretVault,
  system: string | undefined,
  messages: M[],
): SealedRequest<M> {
  const sealed: SealedItem[] = [];
  let sealedSystem: string | undefined;
  if (system !== undefined) {
    const r = vault.seal(system);
    sealedSystem = r.text;
    sealed.push(...r.sealed);
  }
  const out = messages.map((m) => {
    const r = vault.seal(m.content);
    sealed.push(...r.sealed);
    return r.sealed.length ? { ...m, content: r.text } : m;
  });
  const payload = [sealedSystem ?? '', ...out.map((m) => m.content)].join('\n');
  return { system: sealedSystem, messages: out, sealed, payload };
}

/** Text a tool hands back to the model (e.g. a file it read): sealed with its path known. */
export function sealToolOutput(vault: SecretVault, output: string, file: string | null = null): string {
  return vault.seal(output, file).text;
}

export interface LocalArgument {
  text: string;
  /** How many placeholders were turned back into real values. */
  restored: number;
  /** Placeholder-shaped tokens this vault never issued (left as typed). */
  unknown: string[];
}

/** Restore real values in an argument an agent passes to a local tool. */
export function unsealForLocalUse(vault: SecretVault, text: string): LocalArgument {
  const r = vault.unseal(text);
  return { text: r.text, restored: r.restored.length, unknown: r.unknown };
}
