'use client';

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { formatDateRange } from '../format';
import type { GapRange } from '../statistics';

export interface LegendItem {
  label: string;
  kind: 'solid' | 'dashed' | 'reference' | 'diamond' | 'bar' | 'partial' | 'gap';
  color: string;
}

export interface TableColumn {
  label: string;
  align?: 'left' | 'right';
}

export interface TableRow {
  key: string;
  cells: readonly string[];
}

export interface ChartFrameProps {
  title: string;
  description: string;
  legend?: readonly LegendItem[];
  gaps?: readonly GapRange[];
  gapNoun?: string;
  tableColumns?: readonly TableColumn[];
  tableRows?: readonly TableRow[];
  tableCaption?: string;
  initialWidth?: number;
  note?: string;
  children: (ctx: { width: number; titleId: string; descId: string }) => ReactNode;
}

const DEFAULT_SAFE_WIDTH = 328;

export function ChartFrame({
  title,
  description,
  legend,
  gaps,
  gapNoun = 'logged entry',
  tableColumns,
  tableRows,
  tableCaption,
  initialWidth = DEFAULT_SAFE_WIDTH,
  note,
  children,
}: ChartFrameProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(initialWidth);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;

    const measure = () => {
      const next = Math.floor(node.getBoundingClientRect().width);
      if (Number.isFinite(next) && next >= 160) {
        setWidth(next);
      }
    };

    measure();
    if (typeof ResizeObserver === 'undefined') return;

    const observer = new ResizeObserver(() => measure());
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return (
    <div className="min-w-0 space-y-2.5">
      {legend && legend.length > 0 && (
        <ul
          aria-label={`${title} legend`}
          className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5 text-xs text-[var(--lp-sheet-muted)]"
        >
          {legend.map((item) => (
            <li key={item.label} className="inline-flex items-center gap-1.5">
              <LegendSwatch kind={item.kind} color={item.color} />
              <span>{item.label}</span>
            </li>
          ))}
        </ul>
      )}

      <div ref={containerRef} className="min-w-0 w-full">
        {children({ width, titleId, descId })}
      </div>

      {note && (
        <p className="text-xs leading-relaxed text-[var(--lp-sheet-muted)]">{note}</p>
      )}

      {gaps && gaps.length > 0 && (
        <ul
          aria-label={`${title} tracking gaps`}
          className="flex flex-wrap gap-1.5 text-[11px] text-[var(--lp-sheet-muted)]"
        >
          {gaps.slice(-3).map((gap) => (
            <li
              key={`${gap.start}-${gap.endExclusive}`}
              className="lp-tabular rounded-full border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)] px-2.5 py-0.5"
            >
              {gap.days} days without a {gapNoun} ({formatDateRange(gap)})
            </li>
          ))}
        </ul>
      )}

      {tableColumns && tableRows && tableRows.length > 0 && (
        <details className="rounded-2xl border border-[var(--lp-sheet-border)] bg-[var(--lp-sheet-card)]/60 px-3 py-2 text-xs">
          <summary className="cursor-pointer select-none py-1 font-semibold text-[var(--lp-sheet-ink)]">
            View exact values ({tableRows.length})
          </summary>
          <div className="mt-2 max-h-60 overflow-y-auto">
            <table className="w-full border-collapse text-left text-xs">
              <caption className="sr-only">{tableCaption ?? `${title}: ${description}`}</caption>
              <thead>
                <tr className="border-b border-[var(--lp-sheet-border)] text-[var(--lp-sheet-muted)]">
                  {tableColumns.map((col) => (
                    <th
                      key={col.label}
                      scope="col"
                      className={`py-1.5 font-semibold ${col.align === 'right' ? 'text-right' : 'text-left'}`}
                    >
                      {col.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {tableRows.map((row) => (
                  <tr
                    key={row.key}
                    className="border-b border-[var(--lp-sheet-border)]/60 last:border-b-0"
                  >
                    {row.cells.map((cell, index) => (
                      <td
                        key={`${row.key}-${index}`}
                        className={`py-1.5 ${
                          tableColumns[index]?.align === 'right'
                            ? 'lp-tabular text-right font-mono'
                            : 'text-left'
                        }`}
                      >
                        {cell}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

function LegendSwatch({ kind, color }: { kind: LegendItem['kind']; color: string }) {
  if (kind === 'diamond') {
    return (
      <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" className="shrink-0">
        <polygon points="6,1 11,6 6,11 1,6" fill="var(--lp-sheet-raised)" stroke={color} strokeWidth="2" />
      </svg>
    );
  }
  if (kind === 'bar') {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-2.5 w-2.5 shrink-0 rounded-[3px]"
        style={{ backgroundColor: color }}
      />
    );
  }
  if (kind === 'partial') {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-2.5 w-2.5 shrink-0 rounded-[3px] border border-dashed"
        style={{ borderColor: color, backgroundColor: 'transparent' }}
      />
    );
  }
  if (kind === 'gap') {
    return (
      <span
        aria-hidden="true"
        className="inline-block h-2.5 w-3.5 shrink-0 rounded-[3px]"
        style={{ backgroundColor: color, opacity: 0.25 }}
      />
    );
  }
  return (
    <svg aria-hidden="true" width="18" height="10" viewBox="0 0 18 10" className="shrink-0">
      <line
        x1="1"
        y1="5"
        x2="17"
        y2="5"
        stroke={color}
        strokeWidth={kind === 'reference' ? 1.5 : 2}
        strokeDasharray={kind === 'dashed' ? '5 3' : kind === 'reference' ? '2 3' : undefined}
        strokeLinecap="round"
      />
    </svg>
  );
}
