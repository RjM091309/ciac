import React from 'react';
import { Lock } from 'lucide-react';

/**
 * Status of an active account locked out by too many wrong passwords — shown
 * instead of "Active" (one chip, not two). It unlocks by itself at `until`.
 */
export function LockedBadge({ until }: { until?: string | null }) {
  const at = until ? new Date(until) : null;
  const time =
    at && !Number.isNaN(at.getTime())
      ? at.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
      : null;
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold whitespace-nowrap"
      style={{ backgroundColor: 'rgba(239,68,68,.12)', color: '#dc2626' }}
      title={`Too many wrong passwords — signs in again ${time ? `after ${time}` : 'once the lockout ends'}.`}
    >
      <Lock size={10} strokeWidth={2.5} />
      Locked{time ? ` · until ${time}` : ''}
    </span>
  );
}
