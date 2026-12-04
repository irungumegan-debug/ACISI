import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../lib/api';

/** Loads now, then again every `ms` while the tab is visible. `reload` refreshes at once. */
export function usePolling<T>(load: () => Promise<T>, ms: number): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(() => {
    loadRef
      .current()
      .then((d) => {
        setData(d);
        setError(null);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load. Check your connection.'));
  }, []);

  useEffect(() => {
    reload();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') reload();
    }, ms);
    return () => window.clearInterval(timer);
  }, [reload, ms]);

  return { data, error, reload };
}

export function errorText(err: unknown): string {
  return err instanceof ApiError ? err.message : 'Something went wrong. Try again.';
}

export function minutesText(m: number | null | undefined): string {
  if (m === null || m === undefined) return '-';
  if (m < 1) return 'under 1 min';
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} h ${m % 60} min`;
}

/** "just now", "5 min ago", "1 h 10 min ago". */
export function agoText(m: number | null | undefined): string {
  if (m === null || m === undefined) return '';
  return m < 1 ? 'just now' : `${minutesText(m)} ago`;
}

export const DESK_STATUS_LABEL = { AVAILABLE: 'Serving', BREAK: 'On break', AWAY: 'Away' } as const;

/** Today in Kenya (UTC+3) as YYYY-MM-DD. */
export function kenyaToday(): string {
  return new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
}

export function addDays(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

export function Notice({ tone, children }: { tone: 'error' | 'ok' | 'warn'; children: React.ReactNode }) {
  const cls =
    tone === 'error'
      ? 'border-red-200 bg-red-50 text-red-800'
      : tone === 'ok'
        ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
        : 'border-amber-200 bg-amber-50 text-amber-900';
  return (
    <p role={tone === 'error' ? 'alert' : 'status'} className={`rounded-xl border px-3.5 py-2.5 text-sm ${cls}`}>
      {children}
    </p>
  );
}
