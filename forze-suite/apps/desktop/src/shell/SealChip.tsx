import { useState } from 'react';
import { Lock, LockOpen } from 'lucide-react';
import { useSealedSecrets } from '../workbench/sealedSecretsStore';
import ToggleSwitch from './ToggleSwitch';

/**
 * Status-bar Sealed Secrets chip: how many credentials were kept out of model
 * requests this session. Click for the outbound ledger: every call, which
 * provider it went to, its size, and which kinds of secret were sealed from
 * which file and line. The ledger never holds a value.
 */
export default function SealChip(): JSX.Element {
  const { enabled, ledger, sealedCount, restoredCount, setEnabled } = useSealedSecrets();
  const [open, setOpen] = useState(false);

  const providerLabel = (id: string): string =>
    id === 'anthropic' ? 'Claude' : id === 'gemini' ? 'Gemini' : id;
  const time = (at: number): string =>
    new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  return (
    <div style={{ position: 'relative', display: 'inline-flex' }}>
      <button
        type="button"
        className={`status-bar__chip ${enabled ? '' : 'is-warn'}`}
        onClick={() => setOpen((v) => !v)}
        title={
          enabled
            ? `Sealed Secrets: ${sealedCount} credential${sealedCount === 1 ? '' : 's'} kept out of model requests this session`
            : 'Sealed Secrets is off: agent context is sent as is'
        }
      >
        {enabled ? <Lock size={11} strokeWidth={1.8} /> : <LockOpen size={11} strokeWidth={1.8} />}
        {enabled ? `Sealed ${sealedCount}` : 'Unsealed'}
      </button>

      {open && (
        <>
          <div
            role="presentation"
            onClick={() => setOpen(false)}
            style={{ position: 'fixed', inset: 0, zIndex: 60 }}
          />
          <div
            role="dialog"
            aria-label="Sealed Secrets outbound ledger"
            style={{
              position: 'absolute',
              bottom: '100%',
              right: 0,
              marginBottom: 8,
              width: 340,
              maxHeight: 420,
              overflowY: 'auto',
              zIndex: 61,
              background: 'var(--panel, #1c1c22)',
              border: '1px solid var(--border, rgba(128,128,128,0.3))',
              borderRadius: 10,
              boxShadow: '0 14px 40px rgba(0,0,0,0.4)',
              padding: 12,
              fontSize: 12,
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <span style={{ fontWeight: 600 }}>Sealed Secrets</span>
              <ToggleSwitch checked={enabled} onChange={setEnabled} label="Seal secrets in agent context" />
            </div>
            <div style={{ display: 'flex', gap: 16, marginTop: 8, fontVariantNumeric: 'tabular-nums' }}>
              <span>
                <strong style={{ fontSize: 16 }}>{sealedCount}</strong> <span style={{ opacity: 0.6 }}>sealed</span>
              </span>
              <span>
                <strong style={{ fontSize: 16 }}>{restoredCount}</strong>{' '}
                <span style={{ opacity: 0.6 }}>restored locally</span>
              </span>
              <span>
                <strong style={{ fontSize: 16 }}>{ledger.length}</strong> <span style={{ opacity: 0.6 }}>calls</span>
              </span>
            </div>

            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {ledger.length === 0 ? (
                <span style={{ opacity: 0.55 }}>No model calls yet in this workspace.</span>
              ) : (
                ledger.map((e, i) => (
                  <div
                    key={`${e.at}-${i}`}
                    style={{ borderTop: '1px solid rgba(128,128,128,0.18)', paddingTop: 6 }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                      <span>
                        {providerLabel(e.provider)} <span style={{ opacity: 0.5 }}>{time(e.at)}</span>
                      </span>
                      <span style={{ opacity: 0.6, fontVariantNumeric: 'tabular-nums' }}>
                        {(e.bytesSent / 1024).toFixed(1)} KB sent
                      </span>
                    </div>
                    {e.sealed.length > 0 && (
                      <div style={{ marginTop: 3, display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                        {e.sealed.map((s, j) => (
                          <span
                            key={j}
                            style={{
                              padding: '1px 6px',
                              borderRadius: 5,
                              background: 'rgba(46, 160, 67, 0.16)',
                              fontSize: 10.5,
                            }}
                          >
                            {s.kind}
                            {s.file ? ` · ${s.file}:${s.line}` : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))
              )}
            </div>

            <p style={{ marginTop: 10, opacity: 0.5, fontSize: 10.5, lineHeight: 1.4 }}>
              Models see placeholders like «SECRET:STRIPE_KEY_1». Real values stay in memory on this
              machine and go back in only when an agent writes a file or runs a command.
            </p>
          </div>
        </>
      )}
    </div>
  );
}
