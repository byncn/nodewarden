import { memo } from 'preact/compat';
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Clipboard, Globe } from 'lucide-preact';
import { copyTextToClipboard as copyTextWithFeedback } from '@/lib/clipboard';
import { calcTotpNow } from '@/lib/crypto';
import { t } from '@/lib/i18n';
import type { Cipher } from '@/lib/types';
import LoadingState from '@/components/LoadingState';
import WebsiteIcon from '@/components/vault/WebsiteIcon';
import { formatTotp, isCipherVisibleInNormalVault } from '@/components/vault/vault-page-helpers';

interface TotpCodesPageProps {
  ciphers: Cipher[];
  loading: boolean;
  onNotify: (type: 'success' | 'error', text: string) => void;
}

const TOTP_RING_RADIUS = 14;
const TOTP_RING_CIRCUMFERENCE = 2 * Math.PI * TOTP_RING_RADIUS;
const TOTP_REFRESH_BATCH_SIZE = 16;

interface LiveTotpCode {
  code: string;
  period: number;
}

// One shared 1Hz ticker drives every countdown ring. Each ring re-renders only
// itself, so neither the page nor the (memoized) rows re-render every second.
const tickListeners = new Set<() => void>();
let tickTimer = 0;

function subscribeTotpTick(listener: () => void): () => void {
  if (!tickListeners.size) {
    tickTimer = window.setInterval(() => tickListeners.forEach((notify) => notify()), 1000);
  }
  tickListeners.add(listener);
  return () => {
    tickListeners.delete(listener);
    if (!tickListeners.size) window.clearInterval(tickTimer);
  };
}

// RFC 6238 counters are epoch-aligned, so the countdown for a period is pure
// clock arithmetic and always in sync with the displayed code.
function remainSeconds(period: number): number {
  const epoch = Math.floor(Date.now() / 1000);
  return Math.max(0, period - (epoch % period));
}

function TotpCountdown(props: { period: number }) {
  const [, setTick] = useState(0);
  useEffect(() => subscribeTotpTick(() => setTick((value) => value + 1)), []);
  const period = Math.max(1, props.period || 30);
  const remain = remainSeconds(period);
  const progress = Math.max(0, Math.min(period, remain)) / period;

  return (
    <div
      className="totp-timer"
      title={t('txt_refresh_in_seconds_s', { seconds: remain })}
      aria-label={t('txt_refresh_in_seconds_s', { seconds: remain })}
    >
      <svg viewBox="0 0 36 36" className="totp-ring" role="presentation" aria-hidden="true">
        <circle className="totp-ring-track" cx="18" cy="18" r={TOTP_RING_RADIUS} />
        <circle
          className="totp-ring-progress"
          cx="18"
          cy="18"
          r={TOTP_RING_RADIUS}
          style={{
            strokeDasharray: `${TOTP_RING_CIRCUMFERENCE} ${TOTP_RING_CIRCUMFERENCE}`,
            strokeDashoffset: String(
              TOTP_RING_CIRCUMFERENCE -
              TOTP_RING_CIRCUMFERENCE * progress
            ),
          }}
        />
      </svg>
      <span className="totp-timer-value">{remain}</span>
    </div>
  );
}

function TotpListIcon({ cipher }: { cipher: Cipher }) {
  return <WebsiteIcon cipher={cipher} fallback={<Globe size={18} />} />;
}

interface TotpRowProps {
  cipher: Cipher;
  code: string | null;
  period: number;
  onCopy: (value: string) => void;
}

const TotpRow = memo(function TotpRow(props: TotpRowProps) {
  const name = props.cipher.decName || props.cipher.name || t('txt_no_name');
  const username = props.cipher.login?.decUsername || '';

  return (
    <div className="totp-code-row">
      <div className="totp-code-info">
        <div className="list-icon-wrap">
          <TotpListIcon cipher={props.cipher} />
        </div>
        <div className="totp-code-meta">
          <div className="totp-code-name" title={name}>{name}</div>
          <div className="totp-code-username" title={username}>{username || t('txt_no_username')}</div>
        </div>
      </div>
      <div className="totp-code-main">
        <strong>{props.code ? formatTotp(props.code) : t('txt_text_3')}</strong>
        <TotpCountdown period={props.period} />
        <button type="button" className="btn btn-secondary small totp-copy-btn" onClick={() => props.onCopy(props.code || '')} aria-label={t('txt_copy')}>
          <Clipboard size={14} className="btn-icon" />
        </button>
      </div>
    </div>
  );
});

export default function TotpCodesPage(props: TotpCodesPageProps) {
  const [totpCodes, setTotpCodes] = useState<Record<string, LiveTotpCode | null>>({});
  const [columnCount, setColumnCount] = useState(1);
  const listRef = useRef<HTMLDivElement | null>(null);
  // Per-item TOTP window (code + period + window counter); lets the 1Hz loop skip
  // all crypto work while the current 30s (or custom) window is still valid.
  const totpWindowRef = useRef<Record<string, { code: string; period: number; counter: number }>>({});

  async function copyToClipboard(value: string): Promise<void> {
    await copyTextWithFeedback(value, { successMessage: t('txt_code_copied') });
  }

  const onCopy = useCallback((value: string) => {
    void copyToClipboard(value);
  }, []);

  const nameCollator = useMemo(
    () => new Intl.Collator(undefined, { sensitivity: 'base', numeric: true }),
    []
  );

  const totpItems = useMemo(
    () =>
      props.ciphers
        .filter((cipher) => isCipherVisibleInNormalVault(cipher) && !!cipher.login?.decTotp)
        .sort((a, b) => {
          const nameA = (a.decName || a.name || '').trim();
          const nameB = (b.decName || b.name || '').trim();
          return nameCollator.compare(nameA, nameB);
        }),
    [props.ciphers, nameCollator]
  );

  useEffect(() => {
    if (!totpItems.length) {
      setTotpCodes({});
      return;
    }
    let stopped = false;
    let activeRun = 0;
    let timer = 0;

    const refreshCodes = async () => {
      const runId = ++activeRun;
      const epoch = Math.floor(Date.now() / 1000);
      const windows = totpWindowRef.current;
      const nextCodes: Record<string, LiveTotpCode | null> = {};
      const pending: Cipher[] = [];

      for (const cipher of totpItems) {
        const cached = windows[cipher.id];
        if (cached && Math.floor(epoch / cached.period) === cached.counter) {
          nextCodes[cipher.id] = { code: cached.code, period: cached.period };
          continue;
        }
        pending.push(cipher);
      }

      for (let start = 0; start < pending.length; start += TOTP_REFRESH_BATCH_SIZE) {
        if (stopped || runId !== activeRun) return;
        const batch = pending.slice(start, start + TOTP_REFRESH_BATCH_SIZE);
        const entries = await Promise.all(
          batch.map(async (cipher) => {
            try {
              const next = await calcTotpNow(cipher.login?.decTotp || '');
              return [cipher.id, next] as const;
            } catch {
              return [cipher.id, null] as const;
            }
          })
        );
        for (const [id, code] of entries) nextCodes[id] = code;
        if (start + TOTP_REFRESH_BATCH_SIZE < pending.length) {
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
        }
      }
      if (stopped || runId !== activeRun) return;

      for (const id of Object.keys(windows)) {
        if (!(id in nextCodes)) delete windows[id];
      }
      for (const [id, live] of Object.entries(nextCodes)) {
        if (!live) continue;
        windows[id] = {
          code: live.code,
          period: live.period,
          counter: Math.floor(epoch / live.period),
        };
      }

      setTotpCodes((prev) => {
        let changed = false;
        const next: Record<string, LiveTotpCode | null> = { ...prev };
        for (const id of Object.keys(next)) {
          if (id in nextCodes) continue;
          delete next[id];
          changed = true;
        }
        for (const [id, live] of Object.entries(nextCodes)) {
          const prevLive = next[id];
          if (prevLive?.code === live?.code && prevLive?.period === live?.period) continue;
          next[id] = live;
          changed = true;
        }
        return changed ? next : prev;
      });
    };

    void refreshCodes();
    timer = window.setInterval(() => void refreshCodes(), 1000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [totpItems]);

  useEffect(() => {
    const element = listRef.current;
    if (!element) return;

    const gap = 10;
    const minCardWidth = 320;
    const maxColumns = 4;

    const updateColumns = () => {
      const width = element.clientWidth;
      if (!width) return;
      const next = Math.max(1, Math.min(maxColumns, Math.floor((width + gap) / (minCardWidth + gap))));
      setColumnCount(next);
    };

    updateColumns();
    const observer = new ResizeObserver(() => updateColumns());
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="totp-codes-page">
      <div className="card">
        <div className="section-head">
          <h3 className="detail-title">{t('txt_verification_code')}</h3>
        </div>
        <div
          ref={listRef}
          className="totp-codes-list"
          style={{ '--totp-columns': String(columnCount) } as Record<string, string>}
        >
          {!totpItems.length && props.loading && <LoadingState lines={6} />}
          {!totpItems.length && !props.loading && <div className="empty">{t('txt_no_verification_codes')}</div>}
          {totpItems.map((cipher) => (
            <TotpRow
              key={cipher.id}
              cipher={cipher}
              code={totpCodes[cipher.id]?.code || null}
              period={totpCodes[cipher.id]?.period || 30}
              onCopy={onCopy}
            />
          ))}
        </div>
      </div>
    </div>
  );
}
