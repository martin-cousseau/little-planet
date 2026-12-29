'use client';

import type { ReactNode } from 'react';
import type { DataSource } from './contracts';

export interface KpiCardProps {
  label: string;
  value: string;
  detail?: string;
  tone?: 'neutral' | 'sage' | 'amber';
}

export interface MetricStateProps {
  status: DataSource<unknown>['status'];
  title: string;
  description: string;
  onRetry?: () => void;
}

const TONE_ACCENT: Record<NonNullable<KpiCardProps['tone']>, string> = {
  neutral: 'text-[var(--lp-sheet-ink)]',
  sage: 'text-[var(--lp-accent-sage)]',
  amber: 'text-[var(--lp-accent-honey)]',
};

export function KpiCard({ label, value, detail, tone = 'neutral' }: KpiCardProps) {
  return (
    <div className="lp-analytics-card flex flex-col justify-between p-3.5 sm:p-4">
      <span className="text-xs font-medium text-[var(--lp-sheet-muted)]">{label}</span>
      <span
        className={`lp-tabular mt-1.5 font-mono text-[24px] font-bold leading-tight tracking-[-0.02em] sm:text-[28px] ${TONE_ACCENT[tone]}`}
      >
        {value}
      </span>
      {detail && (
        <span className="mt-1 text-xs leading-snug text-[var(--lp-sheet-muted)]">{detail}</span>
      )}
    </div>
  );
}

export function KpiStrip({ children, label = 'Key metrics' }: { children: ReactNode; label?: string }) {
  return (
    <div
      role="region"
      aria-label={label}
      className="grid grid-cols-2 gap-3 sm:grid-cols-4"
    >
      {children}
    </div>
  );
}

export function MetricCard({
  title,
  subtitle,
  badge,
  action,
  children,
  className = '',
}: {
  title: string;
  subtitle?: string;
  badge?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={`lp-analytics-card p-3.5 sm:p-4 ${className}`}>
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-[1_1_12rem]">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[17px] font-semibold leading-snug tracking-[-0.015em] text-[var(--lp-sheet-ink)] sm:text-[18px]">
              {title}
            </h2>
            {badge}
          </div>
          {subtitle && (
            <p className="mt-0.5 text-xs leading-relaxed text-[var(--lp-sheet-muted)]">
              {subtitle}
            </p>
          )}
        </div>
        {action && <div className="max-w-full">{action}</div>}
      </div>
      {children}
    </section>
  );
}

export function MetricState({ status, title, description, onRetry }: MetricStateProps) {
  const pillText =
    status === 'not-tracked'
      ? 'Not tracked yet'
      : status === 'loading'
        ? 'Loading'
        : status === 'revoked'
          ? 'Unavailable'
          : status === 'error'
            ? 'Could not load'
            : null;

  return (
    <div
      role={status === 'loading' ? 'status' : undefined}
      data-metric-status={status}
      className="lp-analytics-subcard flex flex-col items-start gap-2 p-4"
    >
      {pillText && (
        <span className="inline-flex items-center rounded-full border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-raised)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--lp-sheet-muted)]">
          {pillText}
        </span>
      )}
      <p className="text-sm font-semibold text-[var(--lp-sheet-ink)]">{title}</p>
      <p className="text-xs leading-relaxed text-[var(--lp-sheet-muted)]">{description}</p>
      {status === 'error' && onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="lp-analytics-chip mt-1 min-h-11 px-4 text-xs font-semibold"
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function OnlyYouBadge() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--lp-sheet-muted)]">
      <svg
        aria-hidden="true"
        width="11"
        height="11"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <rect x="4" y="11" width="16" height="10" rx="2" />
        <path d="M8 11V7a4 4 0 0 1 8 0v4" />
      </svg>
      Only you
    </span>
  );
}

export function ChartLegend({
  items,
}: {
  items: readonly { label: string; color: string; detail?: string }[];
}) {
  return (
    <ul className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-[var(--lp-sheet-muted)]">
      {items.map((item) => (
        <li key={item.label} className="inline-flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: item.color }}
          />
          <span className="font-medium text-[var(--lp-sheet-ink)]">{item.label}</span>
          {item.detail && <span className="lp-tabular">{item.detail}</span>}
        </li>
      ))}
    </ul>
  );
}

export function AnalyticsIcon({ size = 15 }: { size?: number }) {
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      className="shrink-0"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M4 19V5" />
      <path d="M4 19h16" />
      <path d="M8 15v-3" />
      <path d="M12 15V9" />
      <path d="M16 15v-5" />
      <path d="M20 15V7" />
    </svg>
  );
}
