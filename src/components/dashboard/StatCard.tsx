import React from 'react';
import { TrendingUp } from 'lucide-react';
import { cn } from '../../lib/utils';

/**
 * The stat card of every dashboard (admin, each staff role, Locator portal,
 * and the tiles inside the Compliance section): icon + label on top, the
 * figure below, with an optional line or chip beside it. One component, so
 * the dashboards can't drift apart again.
 */
export function StatCard({
  label,
  value,
  icon: Icon,
  sub,
  note,
  noteTone = 'good',
  tone,
  inset,
  onClick,
  className,
}: {
  label: string;
  value: React.ReactNode;
  icon: React.ComponentType<{ size?: number | string; style?: React.CSSProperties }>;
  /** Plain small text beside the figure, e.g. "0 of 270". */
  sub?: string;
  /** Small chip beside the figure, e.g. "5 new · 0 renewal". */
  note?: string;
  noteTone?: 'good' | 'warn';
  /** Colour of the figure when it should stand out (expired, overdue…). */
  tone?: string;
  /** Inside another card: an outline instead of the floating card's shadow. */
  inset?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <div
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onClick={onClick}
      onKeyDown={
        onClick
          ? (e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                onClick();
              }
            }
          : undefined
      }
      className={cn(
        'p-3.5 flex flex-col justify-between gap-3 min-w-0 transition-colors',
        inset ? 'rounded-2xl border' : 'glass-card !border-transparent',
        onClick && 'cursor-pointer hover:brightness-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--nav-active-bg)]',
        className,
      )}
      style={inset ? { borderColor: 'var(--border-subtle)' } : { backgroundColor: 'var(--surface)' }}
    >
      <div className="flex items-center gap-2 min-w-0">
        <div className="p-1.5 rounded-lg border shrink-0" style={{ backgroundColor: 'var(--icon-tile-bg)', borderColor: 'var(--border-subtle)' }}>
          <Icon size={16} style={{ color: 'var(--icon-accent)' }} />
        </div>
        <span className="text-[11px] font-medium text-secondary leading-tight line-clamp-2">{label}</span>
      </div>
      {/* The line or chip drops under the figure when the card is too narrow for both. */}
      <div className="flex flex-wrap items-end justify-between gap-x-2 gap-y-1 min-w-0">
        <p className="text-xl font-bold tracking-tight leading-6 tabular-nums truncate min-w-0 max-w-full" style={{ color: tone || 'var(--text)' }}>
          {value}
        </p>
        {sub ? <span className="text-[10px] leading-5 text-secondary truncate min-w-0 max-w-full">{sub}</span> : null}
        {note ? (
          <div
            className={cn(
              'flex items-center gap-1 text-[10px] font-bold px-2 py-1 rounded-full min-w-0 max-w-full',
              noteTone === 'good' ? 'text-[var(--chip-up)] bg-emerald-400/10' : 'text-[var(--chip-down)] bg-orange-400/10',
            )}
          >
            <TrendingUp size={10} className={cn('shrink-0', noteTone === 'warn' && 'rotate-180')} />
            <span className="truncate">{note}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
