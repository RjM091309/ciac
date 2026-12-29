import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import {
  AlertTriangle,
  CalendarClock,
  ClipboardCheck,
  ClipboardList,
  FileText,
  Loader2,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  UserCheck,
  X,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { AppSelect } from '../ui/AppSelect';
import { DataTableControls } from '../ui/DataTableControls';
import { DatePicker, parseYmd, toYmd } from '../ui/DatePicker';
import { EmptyState } from '../ui/EmptyState';
import { TableSkeleton } from '../ui/Skeleton';
import { useControlPanelAccess } from '../../context/ControlPanelAccessContext';
import { ComplianceRequirementsManagement } from './ComplianceRequirements';
import { TOOLBAR_BTN_PRIMARY } from '../ui/buttons';

const MENU_KEY = 'compliance:inspections';

const STATUS_LABELS: Record<string, string> = {
  SCHEDULED: 'Scheduled',
  IN_PROGRESS: 'In Progress',
  COMPLETED: 'Completed',
  CANCELLED: 'Cancelled',
};
const STATUS_ORDER = ['SCHEDULED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'];
const RESULTS = ['PASSED', 'PASSED_WITH_FINDINGS', 'FAILED'];
const RESULT_LABELS: Record<string, string> = {
  PASSED: 'Passed',
  PASSED_WITH_FINDINGS: 'Passed w/ Findings',
  FAILED: 'Failed',
};
const SEVERITIES = ['LOW', 'MEDIUM', 'HIGH'];
const ACTION_STATUSES = ['PENDING', 'IN_PROGRESS', 'DONE', 'OVERDUE'];

type InspectionRow = {
  id: number;
  application_id: number | null;
  proponent_id: number;
  proponent_name: string | null;
  /** The locator's Ref No and latest application type, as shown on
   * Registered Locator. */
  proponent_ref_no: string | null;
  proponent_business_type: string | null;
  inspection_type_id: number | null;
  inspection_type_name: string | null;
  inspection_type_code: string | null;
  /** Category of the Compliance Requirement inspected; null for older
   * inspections that still carry a retired inspection type. */
  inspection_category: string | null;
  title: string;
  scheduled_date: string | null;
  conducted_date: string | null;
  validity_from: string | null;
  validity_to: string | null;
  assigned_inspector_id: number | null;
  inspector_name: string | null;
  inspector_username: string | null;
  status: string;
  result: string | null;
  total_findings: number;
  open_findings: number;
  open_actions: number;
  overdue_actions: number;
};

type FindingRow = {
  id: number;
  category: string | null;
  severity: string | null;
  description: string;
  recommendation: string | null;
  status: string;
};

type ActionRow = {
  id: number;
  finding_id: number | null;
  finding_description: string | null;
  action_required: string;
  responsible_party: string | null;
  due_date: string | null;
  status: string;
  completed_date: string | null;
  remarks: string | null;
};

type DocRow = {
  id: number;
  doc_kind: string;
  file_name: string;
  storage_path: string;
  created_at: string | null;
};

type ActivityRow = {
  id: number;
  action: string;
  detail: string | null;
  actor_name: string | null;
  actor_username: string | null;
  created_at: string | null;
};

// A file the locator uploaded for a checklist item from the portal
// (newest first; every earlier upload is kept as history).
type LocatorUpload = {
  id: number;
  item_code: string;
  original_file_name: string | null;
  file_name: string;
  validity_to: string | null;
  status: 'SUBMITTED' | 'ACCEPTED' | 'REJECTED' | string;
  uploaded_at: string;
  uploaded_by_name?: string | null;
  // 1 = the locator uploaded it from the portal; 0 = staff uploaded it for them.
  uploaded_by_locator?: number | boolean;
};
const uploadedBy = (u: LocatorUpload) =>
  Number(u.uploaded_by_locator) ? 'by locator' : `by ${u.uploaded_by_name || 'staff'}`;
const UPLOAD_STATUS: Record<string, { label: string; color: string }> = {
  SUBMITTED: { label: 'Under review', color: '#3b82f6' },
  ACCEPTED: { label: 'Accepted', color: '#10b981' },
  REJECTED: { label: 'Rejected', color: '#ef4444' },
};

type ComplianceItem = {
  code: string;
  group: 'COMPLIANCE' | 'PERMITS' | 'PERFORMANCE';
  name: string;
  particular: string | null;
  commitment: string | null;
  actual: string | null;
  validity_from: string | null;
  validity_to: string | null;
  status: string;
  remarks: string | null;
  date_submitted: string | null;
  // Per-locator: REQUIRED (applicable, the default) / NOT_APPLICABLE, set here
  // by the Compliance Officer. Only REQUIRED items count anywhere.
  applicability?: 'REQUIRED' | 'NOT_APPLICABLE' | string;
  applicability_reason?: string | null;
};
const APPLICABILITY_LABELS: Record<string, string> = {
  REQUIRED: 'Applicable',
  NOT_APPLICABLE: 'Not applicable',
};

type DetailPayload = {
  inspection: InspectionRow & { summary: string | null; application_id: number | null; contract_id: number | null };
  findings: FindingRow[];
  corrective_actions: ActionRow[];
  documents: DocRow[];
  activity: ActivityRow[];
};

type Summary = {
  by_status: Record<string, number>;
  by_result: Record<string, number>;
  total: number;
  overdue_actions: number;
  open_findings: number;
  by_proponent: {
    proponent_id: number;
    proponent_name: string;
    total_inspections: number;
    completed_inspections: number;
    failed_inspections: number;
    last_inspection_date: string | null;
    open_findings: number;
    open_actions: number;
    overdue_actions: number;
  }[];
};

type Meta = {
  inspectors: { id: number; full_name: string | null; username: string }[];
  proponents: { id: number; business_name: string }[];
  /** Active Compliance Requirements — what an inspection covers. */
  types: { code: string; name: string; category: string }[];
};

function fmtDate(v: string | null | undefined) {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

/** "Sep 25, 2026 – Sep 25, 2027", or null when neither date is set. */
function fmtValidity(from: string | null | undefined, to: string | null | undefined) {
  if (!from && !to) return null;
  return `${fmtDate(from)} – ${fmtDate(to)}`;
}

/** Expired once the end date has passed; expiring within 30 days of it. */
function validityState(to: string | null | undefined): 'expired' | 'expiring' | 'valid' | null {
  if (!to) return null;
  const end = new Date(to);
  if (Number.isNaN(end.getTime())) return null;
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = (end.getTime() - today.getTime()) / 86_400_000;
  return days < 0 ? 'expired' : days <= 30 ? 'expiring' : 'valid';
}

const VALIDITY_COLOR = { expired: '#ef4444', expiring: '#f59e0b', valid: undefined } as const;

/** A DATE the API sent ("2026-09-25T00:00:00.000Z") as YYYY-MM-DD. */
function ymdOf(v: string | null | undefined) {
  return toYmd(parseYmd(v));
}

function statusBadge(status: string) {
  switch (status) {
    case 'COMPLETED':
      return { bg: 'rgba(16,185,129,.14)', color: '#10b981', border: 'rgba(16,185,129,.38)' };
    case 'CANCELLED':
      return { bg: 'rgba(148,163,184,.14)', color: '#94a3b8', border: 'rgba(148,163,184,.28)' };
    case 'IN_PROGRESS':
      return { bg: 'rgba(59,130,246,.14)', color: '#3b82f6', border: 'rgba(59,130,246,.38)' };
    default:
      return { bg: 'rgba(245,158,11,.14)', color: '#f59e0b', border: 'rgba(245,158,11,.38)' };
  }
}

function resultBadge(result: string | null) {
  if (result === 'PASSED') return { bg: 'rgba(16,185,129,.14)', color: '#10b981', border: 'rgba(16,185,129,.38)' };
  if (result === 'FAILED') return { bg: 'rgba(239,68,68,.14)', color: '#ef4444', border: 'rgba(239,68,68,.38)' };
  if (result === 'PASSED_WITH_FINDINGS')
    return { bg: 'rgba(245,158,11,.14)', color: '#f59e0b', border: 'rgba(245,158,11,.38)' };
  return { bg: 'rgba(148,163,184,.14)', color: '#94a3b8', border: 'rgba(148,163,184,.28)' };
}

function actionBadge(status: string) {
  if (status === 'DONE') return { bg: 'rgba(16,185,129,.14)', color: '#10b981', border: 'rgba(16,185,129,.38)' };
  if (status === 'OVERDUE') return { bg: 'rgba(239,68,68,.14)', color: '#ef4444', border: 'rgba(239,68,68,.38)' };
  if (status === 'IN_PROGRESS')
    return { bg: 'rgba(59,130,246,.14)', color: '#3b82f6', border: 'rgba(59,130,246,.38)' };
  return { bg: 'rgba(245,158,11,.14)', color: '#f59e0b', border: 'rgba(245,158,11,.38)' };
}

const typeBadgeStyle = {
  background: 'rgba(99,102,241,0.18)',
  color: '#818cf8',
  borderColor: 'rgba(99,102,241,0.4)',
};

function statusProgress(status: string) {
  const percent = status === 'COMPLETED' ? 100 : status === 'IN_PROGRESS' ? 50 : status === 'CANCELLED' ? 0 : 0;
  const barColor = percent >= 100 ? '#10b981' : percent >= 50 ? '#3b82f6' : '#f59e0b';
  return { percent, barColor };
}

type LocatorComplianceRow = {
  proponent_id: number;
  proponent_name: string;
  ref_no: string | null;
  business_type: string | null;
  inspections: number;
  total: number;
  complied: number;
  submitted: number;
  pending: number;
  not_complied: number;
  expired: number;
  expiring: number;
  status: 'IN_PROGRESS' | 'COMPLETED';
  items: { code: string; name: string; category: string; status: string; applicability?: string; validity_to: string | null }[];
};

const REQUIREMENT_STATUS_ICON: Record<string, typeof CalendarClock> = {
  PENDING: CalendarClock,
  SUBMITTED: ClipboardList,
  COMPLIED: ShieldCheck,
  NOT_COMPLIED: X,
};

const REQ_TOOLTIP_ROW_HEIGHT = 34;

/** Hover summary for the Compliance count: one row per requirement group
 * (Compliance / Permits / Performance) with its complied/total, plus flags
 * for anything not complied or with expired/expiring validity. Never lists
 * individual requirements — the tooltip can't scroll (those are in the
 * locator's checklist). Same popover as Assessment's compliance tooltip —
 * portaled with `position: fixed` so the table's overflow wrapper can't clip it. */
function RequirementsTooltip({
  items,
  children,
}: {
  items: LocatorComplianceRow['items'];
  children: React.ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; openUp: boolean; arrowLeft: number } | null>(null);
  const triggerRef = useRef<HTMLSpanElement>(null);
  const width = TOOLTIP_WIDTH + 90;
  const groups = useMemo(() => {
    const map = new Map<string, { key: string; items: LocatorComplianceRow['items'] }>();
    // Items not applicable to this locator don't count.
    for (const it of (items || []).filter((x) => !x.applicability || x.applicability === 'REQUIRED')) {
      const key = it.category || '';
      const g = map.get(key) || { key, items: [] };
      g.items.push(it);
      map.set(key, g);
    }
    return Array.from(map.values());
  }, [items]);

  const computePosition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const tooltipHeight = groups.length * REQ_TOOLTIP_ROW_HEIGHT + TOOLTIP_PADDING;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < tooltipHeight + TOOLTIP_VIEWPORT_MARGIN && rect.top > tooltipHeight + TOOLTIP_VIEWPORT_MARGIN;
    const left = Math.min(Math.max(TOOLTIP_VIEWPORT_MARGIN, rect.left), window.innerWidth - width - TOOLTIP_VIEWPORT_MARGIN);
    const top = openUp ? rect.top - 10 : rect.bottom + 10;
    const arrowLeft = Math.min(Math.max(rect.left + TOOLTIP_ARROW_OFFSET - left, 16), width - 16);
    setPos({ top, left, openUp, arrowLeft });
  };

  useEffect(() => {
    if (!open) return;
    const close = () => setOpen(false);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  if (items.length === 0) return <>{children}</>;

  const glass = 'color-mix(in oklab, var(--surface) 82%, transparent)';
  const hairline = '1px solid color-mix(in oklab, var(--border) 70%, transparent)';

  return (
    <>
      <span
        ref={triggerRef}
        className="cursor-help border-b border-dotted"
        style={{ borderColor: 'var(--text-muted)' }}
        onMouseEnter={() => {
          computePosition();
          setOpen(true);
        }}
        onMouseLeave={() => setOpen(false)}
      >
        {children}
      </span>
      {createPortal(
        <AnimatePresence>
          {open && pos ? (
            <motion.div
              className="pointer-events-none fixed z-[150] overflow-hidden"
              style={{
                top: pos.openUp ? undefined : pos.top,
                bottom: pos.openUp ? window.innerHeight - pos.top : undefined,
                left: pos.left,
                width,
                transformOrigin: `${pos.arrowLeft}px ${pos.openUp ? '100%' : '0%'}`,
                backgroundColor: glass,
                backdropFilter: 'blur(20px) saturate(180%)',
                WebkitBackdropFilter: 'blur(20px) saturate(180%)',
                border: hairline,
                boxShadow: '0 4px 12px rgba(0,0,0,.10), 0 1px 3px rgba(0,0,0,.08)',
              }}
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.94 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            >
              <span
                className="absolute h-2.5 w-2.5 rotate-45"
                style={{
                  left: pos.arrowLeft - 5,
                  top: pos.openUp ? undefined : -5,
                  bottom: pos.openUp ? -5 : undefined,
                  backgroundColor: glass,
                  borderLeft: pos.openUp ? 'none' : hairline,
                  borderTop: pos.openUp ? 'none' : hairline,
                  borderRight: pos.openUp ? hairline : 'none',
                  borderBottom: pos.openUp ? hairline : 'none',
                }}
              />
              <div className="relative py-2">
                {groups.map((g, idx) => {
                  const complied = g.items.filter((it) => it.status === 'COMPLIED').length;
                  const notComplied = g.items.filter((it) => it.status === 'NOT_COMPLIED').length;
                  const expired = g.items.filter((it) => validityState(it.validity_to) === 'expired').length;
                  const expiring = g.items.filter((it) => validityState(it.validity_to) === 'expiring').length;
                  const done = complied === g.items.length;
                  const status = done ? 'COMPLIED' : notComplied ? 'NOT_COMPLIED' : 'PENDING';
                  const s = checklistBadge(status);
                  const Icon = REQUIREMENT_STATUS_ICON[status] || CalendarClock;
                  return (
                    <div
                      key={g.key}
                      className={cn('flex items-center gap-2 px-3', idx !== groups.length - 1 && 'border-b')}
                      style={{
                        height: REQ_TOOLTIP_ROW_HEIGHT,
                        borderColor: 'color-mix(in oklab, var(--border) 45%, transparent)',
                      }}
                    >
                      <span
                        className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full"
                        style={{ backgroundColor: s.bg, color: s.color }}
                      >
                        <Icon size={11} strokeWidth={2.5} />
                      </span>
                      <span className="min-w-0 flex-1 truncate text-[12px] font-medium" style={{ color: 'var(--text)' }}>
                        {CHECKLIST_GROUP_LABEL[g.key] || g.key || 'Other'}
                      </span>
                      {notComplied ? (
                        <span className="shrink-0 text-[9px] font-bold uppercase" style={{ color: '#ef4444' }}>
                          {notComplied} not complied
                        </span>
                      ) : null}
                      {expired ? (
                        <span className="shrink-0 text-[9px] font-bold uppercase" style={{ color: VALIDITY_COLOR.expired }}>
                          {expired} expired
                        </span>
                      ) : expiring ? (
                        <span className="shrink-0 text-[9px] font-bold uppercase" style={{ color: VALIDITY_COLOR.expiring }}>
                          {expiring} expiring
                        </span>
                      ) : null}
                      <span className="shrink-0 text-[11px] font-bold tabular-nums" style={{ color: done ? '#10b981' : 'var(--text)' }}>
                        {complied}/{g.items.length}
                      </span>
                    </div>
                  );
                })}
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
}

const TOOLTIP_WIDTH = 250;
const TOOLTIP_ROW_HEIGHT = 42;
const TOOLTIP_PADDING = 16;
const TOOLTIP_VIEWPORT_MARGIN = 8;
const TOOLTIP_ARROW_OFFSET = 16;

/** Hover breakdown for the Progress bar — the bar itself is just a 0/50/100%
 * proxy for `status`, so this surfaces the actual detail behind it (inspector,
 * dates, findings, overdue actions) that got dropped from their own columns
 * when this table was condensed to Locator/Type/Progress/Status/Actions.
 * Same portal-positioned, frosted-glass idiom as the Compliance column
 * tooltip on the Assessment & Evaluation page. */
function InspectionProgressTooltip({ row, children }: { row: InspectionRow; children: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number; openUp: boolean; arrowLeft: number } | null>(null);
  const triggerRef = useRef<HTMLDivElement>(null);

  type Row = { Icon: typeof CalendarClock; label: string; value: string; tone?: string };
  const rows: Row[] = [
    { Icon: UserCheck, label: 'Inspector', value: row.inspector_name || row.inspector_username || 'Unassigned' },
    { Icon: CalendarClock, label: 'Scheduled', value: fmtDate(row.scheduled_date) },
    ...(row.conducted_date ? [{ Icon: CalendarClock, label: 'Conducted', value: fmtDate(row.conducted_date) }] : []),
    {
      Icon: FileText,
      label: 'Findings',
      value: row.total_findings ? `${row.open_findings} open / ${row.total_findings} total` : 'None',
      tone: row.open_findings > 0 ? '#ef4444' : undefined,
    },
    ...(row.overdue_actions > 0
      ? [{ Icon: AlertTriangle, label: 'Corrective actions', value: `${row.overdue_actions} overdue`, tone: '#ef4444' }]
      : []),
    ...(row.result ? [{ Icon: ShieldCheck, label: 'Result', value: RESULT_LABELS[row.result] || row.result, tone: resultBadge(row.result).color }] : []),
  ];

  const computePosition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const tooltipHeight = rows.length * TOOLTIP_ROW_HEIGHT + TOOLTIP_PADDING;
    const spaceBelow = window.innerHeight - rect.bottom;
    const openUp = spaceBelow < tooltipHeight + TOOLTIP_VIEWPORT_MARGIN && rect.top > tooltipHeight + TOOLTIP_VIEWPORT_MARGIN;
    const left = Math.min(Math.max(TOOLTIP_VIEWPORT_MARGIN, rect.left), window.innerWidth - TOOLTIP_WIDTH - TOOLTIP_VIEWPORT_MARGIN);
    const top = openUp ? rect.top - 10 : rect.bottom + 10;
    const arrowLeft = Math.min(Math.max(rect.left + TOOLTIP_ARROW_OFFSET - left, 16), TOOLTIP_WIDTH - 16);
    setPos({ top, left, openUp, arrowLeft });
  };

  useEffect(() => {
    if (!open) return;
    function close() {
      setOpen(false);
    }
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [open]);

  return (
    <>
      <div
        ref={triggerRef}
        className="cursor-help"
        onMouseEnter={() => {
          computePosition();
          setOpen(true);
        }}
        onMouseLeave={() => setOpen(false)}
      >
        {children}
      </div>
      {createPortal(
        <AnimatePresence>
          {open && pos ? (
            <motion.div
              className="pointer-events-none fixed z-[150] overflow-hidden"
              style={{
                top: pos.openUp ? undefined : pos.top,
                bottom: pos.openUp ? window.innerHeight - pos.top : undefined,
                left: pos.left,
                width: TOOLTIP_WIDTH,
                transformOrigin: `${pos.arrowLeft}px ${pos.openUp ? '100%' : '0%'}`,
                backgroundColor: 'color-mix(in oklab, var(--surface) 82%, transparent)',
                backdropFilter: 'blur(20px) saturate(180%)',
                WebkitBackdropFilter: 'blur(20px) saturate(180%)',
                border: '1px solid color-mix(in oklab, var(--border) 70%, transparent)',
                boxShadow: '0 4px 12px rgba(0,0,0,.10), 0 1px 3px rgba(0,0,0,.08)',
              }}
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.94 }}
              transition={{ type: 'spring', stiffness: 420, damping: 32 }}
            >
              <span
                className="absolute h-2.5 w-2.5 rotate-45"
                style={{
                  left: pos.arrowLeft - 5,
                  top: pos.openUp ? undefined : -5,
                  bottom: pos.openUp ? -5 : undefined,
                  backgroundColor: 'color-mix(in oklab, var(--surface) 82%, transparent)',
                  borderLeft: pos.openUp ? 'none' : '1px solid color-mix(in oklab, var(--border) 70%, transparent)',
                  borderTop: pos.openUp ? 'none' : '1px solid color-mix(in oklab, var(--border) 70%, transparent)',
                  borderRight: pos.openUp ? '1px solid color-mix(in oklab, var(--border) 70%, transparent)' : 'none',
                  borderBottom: pos.openUp ? '1px solid color-mix(in oklab, var(--border) 70%, transparent)' : 'none',
                }}
              />
              <div className="relative py-2">
                {rows.map((r, idx) => (
                  <div
                    key={idx}
                    className={cn('flex items-center gap-2.5 px-3.5', idx !== rows.length - 1 && 'border-b')}
                    style={{ height: TOOLTIP_ROW_HEIGHT, borderColor: 'color-mix(in oklab, var(--border) 45%, transparent)' }}
                  >
                    <span
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
                      style={{
                        backgroundColor: r.tone ? `color-mix(in oklab, ${r.tone} 15%, transparent)` : 'var(--control-bg)',
                        color: r.tone || 'var(--text-muted)',
                      }}
                    >
                      <r.Icon size={13} strokeWidth={2.5} />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-secondary">{r.label}</span>
                    <span className="shrink-0 text-[11px] font-semibold text-right" style={{ color: r.tone || 'var(--text)' }}>
                      {r.value}
                    </span>
                  </div>
                ))}
              </div>
            </motion.div>
          ) : null}
        </AnimatePresence>,
        document.body
      )}
    </>
  );
}

function isOverdue(a: ActionRow) {
  if (a.status === 'DONE' || !a.due_date) return false;
  const d = new Date(a.due_date);
  return !Number.isNaN(d.getTime()) && d < new Date();
}

async function apiFetch(path: string, init?: RequestInit) {
  const res = await fetch(path, {
    credentials: 'include',
    headers: init?.body ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json?.success === false) {
    throw new Error(json?.message || `Request failed (${res.status})`);
  }
  return json;
}

function Badge({ label, styles }: { label: string; styles: { bg: string; color: string; border: string } }) {
  return (
    <span
      className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold border whitespace-nowrap"
      style={{ backgroundColor: styles.bg, color: styles.color, borderColor: styles.border }}
    >
      {label}
    </span>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-[11px] font-semibold text-secondary">
      {label}
      {children}
    </label>
  );
}

const inputCls = 'app-input';

function usePagination<T>(items: T[], pageSize: number, page: number) {
  return useMemo(() => {
    const totalPages = Math.max(1, Math.ceil(items.length / Math.max(1, pageSize)));
    const safePage = Math.min(Math.max(1, page), totalPages);
    const start = (safePage - 1) * pageSize;
    const visible =
      totalPages <= 5
        ? Array.from({ length: totalPages }, (_, i) => i + 1)
        : safePage <= 3
          ? [1, 2, 3, 4, 5]
          : safePage >= totalPages - 2
            ? [totalPages - 4, totalPages - 3, totalPages - 2, totalPages - 1, totalPages]
            : [safePage - 2, safePage - 1, safePage, safePage + 1, safePage + 2];
    return {
      totalPages,
      pageItems: items.slice(start, start + pageSize),
      showingFrom: items.length === 0 ? 0 : start + 1,
      showingTo: Math.min(items.length, safePage * pageSize),
      visiblePageNumbers: visible,
    };
  }, [items, pageSize, page]);
}

export function ComplianceInspections({
  locationSearch = '',
  navigate,
}: {
  locationSearch?: string;
  navigate?: (to: string, opts?: { replace?: boolean }) => void;
} = {}) {
  const { fullAccess, crudPermissions } = useControlPanelAccess();
  const perm = crudPermissions[MENU_KEY] || { can_add: false, can_edit: false, can_delete: false };
  const perms = {
    canAdd: fullAccess || perm.can_add,
    canEdit: fullAccess || perm.can_edit,
    canDelete: fullAccess || perm.can_delete,
  };

  const [tab, setTab] = useState<'locators' | 'inspections' | 'requirements'>('locators');
  const [rows, setRows] = useState<InspectionRow[]>([]);
  const [locators, setLocators] = useState<LocatorComplianceRow[]>([]);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [meta, setMeta] = useState<Meta>({ inspectors: [], proponents: [], types: [] });
  const [loading, setLoading] = useState(true);

  const [statusFilter, setStatusFilter] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);

  const [selectedId, setSelectedId] = useState<number | null>(null);
  // New Inspection modal: `proponentId` pre-selects the locator when it's
  // opened from that locator's drawer.
  const [creating, setCreating] = useState<{
    proponentId?: number;
    /** Types that already have an inspection there, left out of the picker. */
    usedTypeCodes?: string[];
  } | null>(null);
  // Inspections drawer: every inspection of one locator.
  const [drawer, setDrawer] = useState<{ proponentId: number; title: string; subtitle: string } | null>(null);

  const loadList = useCallback(async () => {
    const [locatorJson, listJson, summaryJson] = await Promise.all([
      apiFetch('/api/inspections/locators/compliance'),
      apiFetch('/api/inspections'),
      apiFetch('/api/inspections/summary'),
    ]);
    setLocators(locatorJson.data || []);
    setRows(listJson.data || []);
    setSummary(summaryJson.data || null);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const metaJson = await apiFetch('/api/inspections/meta');
        if (!cancelled) setMeta(metaJson.data || { inspectors: [], proponents: [], types: [] });
        await loadList();
      } catch (err) {
        if (!cancelled) toast.error((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadList]);

  useEffect(() => {
    setPage(1);
  }, [statusFilter, search]);

  // Deep-link from a notification's "View" button (?applicationId=...): find
  // the inspection tied to that application (an inspection's own id, not the
  // application id, is what the detail drawer is keyed by) and open it. Waits
  // for the list to finish loading since the match happens against `rows`.
  const consumedNotificationQueryRef = useRef('');
  useEffect(() => {
    if (!navigate || loading) return;
    const search = String(locationSearch || '').trim();
    if (!search || consumedNotificationQueryRef.current === search) return;
    const params = new URLSearchParams(search.startsWith('?') ? search : `?${search}`);
    const rawId = Number(params.get('applicationId') || '');
    if (!Number.isFinite(rawId) || rawId <= 0) return;
    consumedNotificationQueryRef.current = search;
    const match = rows.find((r) => Number(r.application_id) === rawId);
    if (match) {
      setTab('inspections');
      setSelectedId(match.id);
    } else {
      toast.info('No inspection is linked to that application yet.');
    }
    params.delete('applicationId');
    params.delete('notificationId');
    params.delete('focus');
    const cleaned = params.toString();
    navigate(`/compliance/inspections${cleaned ? `?${cleaned}` : ''}`, { replace: true });
  }, [locationSearch, navigate, rows, loading]);

  // One row per registered locator, measured against the active Compliance
  // Requirements (File Maintenance). Its checklist and inspections live in
  // the drawer. Pagination counts locators.
  const filteredLocators = useMemo(() => {
    const q = search.trim().toLowerCase();
    return locators.filter((l) => {
      if (statusFilter && docStateOf(l).key !== statusFilter) return false;
      if (!q) return true;
      return [l.proponent_name, l.ref_no, l.business_type].some((v) => (v || '').toLowerCase().includes(q));
    });
  }, [locators, search, statusFilter]);
  // The first four count locators by the same state as the Status column;
  // the last two count documents.
  const tiles = useMemo(() => {
    const count = (key: string) => locators.filter((l) => docStateOf(l).key === key).length;
    return {
      locators: locators.length,
      needsAction: count('NEEDS_ACTION'),
      inProgress: count('IN_PROGRESS'),
      complete: count('COMPLETE'),
      expiring: locators.reduce((n, l) => n + l.expiring, 0),
      expired: locators.reduce((n, l) => n + l.expired, 0),
    };
  }, [locators]);
  // A locator tile filters the Locators list to that state (again: clears).
  const filterTo = (key: string) => {
    setTab('locators');
    setStatusFilter((cur) => (cur === key ? '' : key));
  };
  const openLocator = (l: LocatorComplianceRow) =>
    setDrawer({
      proponentId: l.proponent_id,
      title: l.proponent_name,
      subtitle: [l.ref_no ? `Ref No ${l.ref_no}` : null, l.business_type].filter(Boolean).join(' · ') || 'Locator compliance',
    });

  const pg = usePagination(filteredLocators, pageSize, page);
  // Inspection standing per locator (open findings / actions, failed, overdue).
  const standingByLocator = useMemo(() => {
    const map = new Map<number, ReturnType<typeof standingOf>>();
    for (const r of summary?.by_proponent || []) map.set(Number(r.proponent_id), standingOf(r));
    return map;
  }, [summary]);

  const refresh = useCallback(async () => {
    try {
      await loadList();
    } catch (err) {
      toast.error((err as Error).message);
    }
  }, [loadList]);

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-3 lg:grid-cols-6 gap-2">
        <StatTile label="Locators" value={loading ? '—' : tiles.locators} onClick={() => filterTo('')} />
        <StatTile
          label="Needs action"
          value={loading ? '—' : tiles.needsAction}
          tone="#ef4444"
          active={statusFilter === 'NEEDS_ACTION'}
          onClick={() => filterTo('NEEDS_ACTION')}
        />
        <StatTile
          label="In progress"
          value={loading ? '—' : tiles.inProgress}
          tone="#3b82f6"
          active={statusFilter === 'IN_PROGRESS'}
          onClick={() => filterTo('IN_PROGRESS')}
        />
        <StatTile
          label="Complete"
          value={loading ? '—' : tiles.complete}
          tone="#10b981"
          active={statusFilter === 'COMPLETE'}
          onClick={() => filterTo('COMPLETE')}
        />
        <StatTile label="Docs expiring soon" value={loading ? '—' : tiles.expiring} tone="#f59e0b" />
        <StatTile label="Docs expired" value={loading ? '—' : tiles.expired} tone="#ef4444" />
      </div>

      <div className="flex items-center gap-1 border-b" style={{ borderColor: 'var(--border)' }}>
        {(
          [
            ['locators', 'Locators'],
            ['inspections', 'Inspections'],
            ['requirements', 'Compliance Requirements'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={cn(
              'px-2.5 sm:px-3 py-2 text-[12px] font-semibold border-b-2 -mb-px transition-colors whitespace-nowrap',
              tab === k ? 'border-[var(--text)] text-[var(--text)]' : 'border-transparent text-secondary hover:text-[var(--text)]'
            )}
          >
            {k === 'requirements' ? (
              <>
                <span className="sm:hidden">Requirements</span>
                <span className="hidden sm:inline">{label}</span>
              </>
            ) : (
              label
            )}
          </button>
        ))}
      </div>

      {tab === 'requirements' ? (
        <ComplianceRequirementsManagement
          onChanged={() => {
            // Locator totals and the New Inspection requirement list both
            // come from this list.
            refresh();
            apiFetch('/api/inspections/meta')
              .then((j) => setMeta(j.data || { inspectors: [], proponents: [], types: [] }))
              .catch(() => undefined);
          }}
        />
      ) : tab === 'inspections' ? (
        <InspectionsTab
          rows={rows}
          loading={loading}
          onOpen={(id) => setSelectedId(id)}
          onNew={perms.canAdd ? () => setCreating({}) : undefined}
        />
      ) : (
        <>
          {/* Same floating card as the other lists (Registered Locator, Renewal Tracking…). */}
          <div className="glass-card p-3 sm:p-5 !border-transparent overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
            {/* Search and filter sit inside the card, like Renewal Tracking. */}
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-3">
              <div className="relative group w-full sm:w-72">
                <Search
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] group-focus-within:text-[var(--text)] transition-colors pointer-events-none"
                />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search locator / ref no…"
                  className="h-9 rounded-lg pl-9 pr-3 text-xs w-full focus:outline-none focus:ring-1 focus:ring-[var(--border)] text-[var(--text)] placeholder:text-[var(--text-muted)] transition-all"
                  style={{ backgroundColor: 'color-mix(in oklab, var(--control-bg) 70%, transparent)' }}
                />
              </div>
              <div className="min-w-0 w-full sm:w-48">
                <AppSelect
                  compact
                  placeholder="All statuses"
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { value: 'NEEDS_ACTION', label: 'Needs action' },
                    { value: 'IN_PROGRESS', label: 'In progress' },
                    { value: 'COMPLETE', label: 'Complete' },
                  ]}
                />
              </div>
            </div>
            {loading ? (
              <div className="py-2">
                <TableSkeleton rows={6} />
              </div>
            ) : filteredLocators.length === 0 ? (
              <EmptyState
                icon={<ClipboardCheck size={40} className="opacity-40" />}
                title="No locators"
                description={locators.length ? 'Try adjusting your search or filters.' : 'No registered locators yet.'}
              />
            ) : (
              <>
              {/* Phones: one card per locator; tap to open its compliance. */}
              <div className="sm:hidden space-y-2">
                {pg.pageItems.map((l) => (
                  <button
                    key={l.proponent_id}
                    type="button"
                    className="w-full text-left rounded-xl p-3 cursor-pointer active:bg-[var(--selected-bg)] transition-colors"
                    style={{
                      border: '1px solid var(--border-subtle)',
                      backgroundColor: 'color-mix(in oklab, var(--control-bg) 35%, transparent)',
                    }}
                    onClick={() => openLocator(l)}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="text-[13px] font-semibold leading-snug break-words" style={{ color: 'var(--text)' }}>
                          {l.ref_no || '—'}
                        </div>
                        <div className="mt-0.5 text-[11px] text-secondary break-words">
                          {l.proponent_name}
                          {l.business_type ? ` · ${l.business_type}` : ''}
                        </div>
                      </div>
                      <Badge label={docStateOf(l).label} styles={docStateOf(l).styles} />
                    </div>
                    <div className="mt-2 text-[11px] text-secondary">
                      {l.complied}/{l.total} complied
                      {l.expired > 0 ? <span style={{ color: '#ef4444' }}> · {l.expired} expired</span> : null}
                    </div>
                  </button>
                ))}
              </div>

              <div className="hidden sm:block overflow-x-auto">
                <table className="min-w-full text-left text-xs">
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                      <th className="px-3 py-2.5 text-[10px] uppercase tracking-wider text-secondary whitespace-nowrap">Ref No.</th>
                      <th className="px-3 py-2.5 text-[10px] uppercase tracking-wider text-secondary whitespace-nowrap">Locator</th>
                      <th className="px-3 py-2.5 text-[10px] uppercase tracking-wider text-secondary whitespace-nowrap">Industry Type</th>
                      <th className="px-3 py-2.5 text-[10px] uppercase tracking-wider text-secondary whitespace-nowrap">Documents</th>
                      <th className="px-3 py-2.5 text-[10px] uppercase tracking-wider text-secondary whitespace-nowrap">Status</th>
                      <th className="px-3 py-2.5 text-[10px] uppercase tracking-wider text-secondary whitespace-nowrap">Inspections</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pg.pageItems.map((l) => (
                      <tr
                        key={l.proponent_id}
                        className="cursor-pointer hover:bg-[var(--control-bg)]/40"
                        style={{ borderTop: '1px solid var(--border-subtle)' }}
                        onClick={() => openLocator(l)}
                      >
                        <td className="px-3 py-2 text-[11px] whitespace-nowrap" style={{ color: 'var(--text)' }}>
                          {l.ref_no || '—'}
                        </td>
                        <td className="px-3 py-2 text-[11px]" style={{ color: 'var(--text)' }}>{l.proponent_name}</td>
                        <td className="px-3 py-2 text-[11px] text-secondary max-w-[180px] truncate" title={l.business_type || ''}>
                          {l.business_type || '—'}
                        </td>
                        <td className="px-3 py-2 text-[11px] text-secondary">
                          <RequirementsTooltip items={l.items}>
                            {l.complied}/{l.total} complied
                          </RequirementsTooltip>
                          {l.expired > 0 ? (
                            <span className="ml-2 font-semibold" style={{ color: '#ef4444' }}>
                              {l.expired} expired
                            </span>
                          ) : l.expiring > 0 ? (
                            <span className="ml-2 font-semibold" style={{ color: '#f59e0b' }}>
                              {l.expiring} expiring
                            </span>
                          ) : null}
                        </td>
                        <td className="px-3 py-2">
                          <Badge label={docStateOf(l).label} styles={docStateOf(l).styles} />
                        </td>
                        <td className="px-3 py-2">
                          {standingByLocator.get(Number(l.proponent_id)) ? (
                            <Badge
                              label={standingByLocator.get(Number(l.proponent_id))!.label}
                              styles={standingByLocator.get(Number(l.proponent_id))!.styles}
                            />
                          ) : (
                            <span className="text-[11px] text-secondary">None yet</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </>
            )}
            <div>
              <DataTableControls
                page={page}
                totalPages={pg.totalPages}
                totalItems={filteredLocators.length}
                showingFrom={pg.showingFrom}
                showingTo={pg.showingTo}
                visiblePageNumbers={pg.visiblePageNumbers}
                pageSize={pageSize}
                pageSizeOptions={[10, 20, 50, 100]}
                onPageSizeChange={setPageSize}
                onPageChange={setPage}
                loading={loading}
              />
            </div>
          </div>
        </>
      )}

      <AnimatePresence>
        {drawer != null ? (
          <LocatorInspectionsDrawer
            proponentId={drawer.proponentId}
            title={drawer.title}
            subtitle={drawer.subtitle}
            canEdit={perms.canEdit}
            inspections={rows.filter((r) => r.proponent_id === drawer.proponentId)}
            onOpenInspection={(id) => setSelectedId(id)}
            onNewInspection={
              perms.canAdd
                ? () =>
                    setCreating({
                      proponentId: drawer.proponentId,
                      usedTypeCodes: rows
                        .filter((r) => r.proponent_id === drawer.proponentId && r.inspection_type_code)
                        .map((r) => r.inspection_type_code as string),
                    })
                : undefined
            }
            onChecklistSaved={refresh}
            onClose={() => setDrawer(null)}
          />
        ) : null}
        {selectedId != null ? (
          <InspectionDetail
            inspectionId={selectedId}
            meta={meta}
            perms={perms}
            onClose={() => setSelectedId(null)}
            onMutated={refresh}
          />
        ) : null}
        {creating ? (
          <NewInspection
            meta={meta}
            defaultProponentId={creating.proponentId}
            usedTypeCodes={creating.usedTypeCodes}
            onClose={() => setCreating(null)}
            onCreated={async (id) => {
              setCreating(null);
              await refresh();
              setSelectedId(id);
            }}
          />
        ) : null}
      </AnimatePresence>
    </div>
  );
}

/** Same stat card as Assessment & Evaluation and the other module pages. */
function StatTile({
  label,
  value,
  tone,
  active,
  onClick,
}: {
  label: string;
  value: React.ReactNode;
  tone?: string;
  active?: boolean;
  onClick?: () => void;
}) {
  const Tag = onClick ? 'button' : 'div';
  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      className={cn(
        'rounded-xl px-2.5 sm:px-3 py-2.5 sm:py-3 flex flex-col gap-1 shadow-sm min-w-0 text-left border transition-colors',
        onClick && 'cursor-pointer hover:border-[var(--border)]',
        active ? 'border-[var(--text-muted)]' : 'border-transparent'
      )}
      style={{ backgroundColor: 'color-mix(in oklab, var(--surface) 94%, white 6%)' }}
    >
      <span className="text-[9px] sm:text-[10px] font-semibold text-secondary uppercase tracking-wide sm:tracking-widest truncate">
        {label}
      </span>
      <span className="text-lg font-bold leading-tight" style={{ color: tone || 'var(--text)' }}>
        {value}
      </span>
    </Tag>
  );
}

/** Every inspection, newest first: search + status filter; a row opens the
 * inspection (findings, corrective actions, result). */
function InspectionsTab({
  rows,
  loading,
  onOpen,
  onNew,
}: {
  rows: InspectionRow[];
  loading: boolean;
  onOpen: (id: number) => void;
  /** Set only for users who may add: shows New Inspection beside the filters. */
  onNew?: () => void;
}) {
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter((r) => {
      if (status && r.status !== status) return false;
      if (!q) return true;
      return [r.title, r.proponent_name, r.proponent_ref_no, r.inspection_type_name, r.inspector_name, r.inspector_username].some((v) =>
        String(v || '').toLowerCase().includes(q)
      );
    });
  }, [rows, search, status]);
  useEffect(() => setPage(1), [search, status]);
  const pg = usePagination(filtered, pageSize, page);

  return (
    <div className="glass-card p-3 sm:p-5 !border-transparent overflow-hidden" style={{ backgroundColor: 'var(--surface)' }}>
      <div className="flex flex-col sm:flex-row sm:items-center gap-2 mb-3">
        <div className="relative group w-full sm:w-72">
          <Search
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] group-focus-within:text-[var(--text)] transition-colors pointer-events-none"
          />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search inspection / locator…"
            className="h-9 rounded-lg pl-9 pr-3 text-xs w-full focus:outline-none focus:ring-1 focus:ring-[var(--border)] text-[var(--text)] placeholder:text-[var(--text-muted)] transition-all"
            style={{ backgroundColor: 'color-mix(in oklab, var(--control-bg) 70%, transparent)' }}
          />
        </div>
        <div className="min-w-0 w-full sm:w-48">
          <AppSelect
            compact
            isClearable
            placeholder="All statuses"
            value={status}
            onChange={(v) => setStatus(v || '')}
            options={STATUS_ORDER.map((k) => ({ value: k, label: STATUS_LABELS[k] || k }))}
          />
        </div>
        {onNew ? (
          <button
            className={`self-end sm:self-auto sm:ml-auto ${TOOLBAR_BTN_PRIMARY}`}
            style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
            onClick={onNew}
          >
            <Plus size={14} />
            New Inspection
          </button>
        ) : null}
      </div>

      {loading ? (
        <div className="py-2">
          <TableSkeleton rows={6} />
        </div>
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheck size={40} className="opacity-40" />}
          title="No inspections"
          description={rows.length ? 'Try adjusting your search or filter.' : 'Use New Inspection to schedule one.'}
        />
      ) : (
        <>
          {/* Phones: one card per inspection. */}
          <div className="sm:hidden space-y-2">
            {pg.pageItems.map((r) => (
              <button
                key={r.id}
                type="button"
                className="w-full text-left rounded-xl p-3 cursor-pointer"
                style={{ border: '1px solid var(--border-subtle)', backgroundColor: 'color-mix(in oklab, var(--control-bg) 35%, transparent)' }}
                onClick={() => onOpen(r.id)}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-[13px] font-semibold break-words" style={{ color: 'var(--text)' }}>{r.title}</div>
                    <div className="mt-0.5 text-[11px] text-secondary break-words">
                      {r.proponent_name || '—'} · {fmtDate(r.conducted_date || r.scheduled_date)}
                    </div>
                  </div>
                  <Badge label={STATUS_LABELS[r.status] || r.status} styles={statusBadge(r.status)} />
                </div>
              </button>
            ))}
          </div>
          <div className="hidden sm:block overflow-x-auto">
            <table className="min-w-full text-left text-xs">
              <thead>
                <tr style={{ borderBottom: '1px solid var(--border-subtle)' }}>
                  {['Inspection', 'Locator', 'Inspector', 'Scheduled', 'Status', 'Result'].map((col) => (
                    <th key={col} className="px-3 py-2.5 text-[10px] uppercase tracking-wider text-secondary whitespace-nowrap">
                      {col}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {pg.pageItems.map((r) => (
                  <tr
                    key={r.id}
                    className="cursor-pointer hover:bg-[var(--control-bg)]/40"
                    style={{ borderTop: '1px solid var(--border-subtle)' }}
                    onClick={() => onOpen(r.id)}
                  >
                    <td className="px-3 py-2 text-[11px]" style={{ color: 'var(--text)' }}>
                      {r.title}
                      {r.inspection_type_name ? <div className="text-[10px] text-secondary">{r.inspection_type_name}</div> : null}
                    </td>
                    <td className="px-3 py-2 text-[11px]" style={{ color: 'var(--text)' }}>
                      {r.proponent_name || '—'}
                      {r.proponent_ref_no ? <div className="text-[10px] text-secondary">{r.proponent_ref_no}</div> : null}
                    </td>
                    <td className="px-3 py-2 text-[11px] text-secondary">{r.inspector_name || r.inspector_username || 'Unassigned'}</td>
                    <td className="px-3 py-2 text-[11px] text-secondary whitespace-nowrap">{fmtDate(r.scheduled_date)}</td>
                    <td className="px-3 py-2">
                      <Badge label={STATUS_LABELS[r.status] || r.status} styles={statusBadge(r.status)} />
                    </td>
                    <td className="px-3 py-2">
                      {r.result ? (
                        <Badge label={RESULT_LABELS[r.result] || r.result} styles={resultBadge(r.result)} />
                      ) : (
                        <span className="text-[11px] text-secondary">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      <div>
        <DataTableControls
          page={page}
          totalPages={pg.totalPages}
          totalItems={filtered.length}
          showingFrom={pg.showingFrom}
          showingTo={pg.showingTo}
          visiblePageNumbers={pg.visiblePageNumbers}
          pageSize={pageSize}
          pageSizeOptions={[10, 20, 50, 100]}
          onPageSizeChange={setPageSize}
          onPageChange={setPage}
          loading={loading}
        />
      </div>
    </div>
  );
}

function LocatorInspectionsDrawer({
  proponentId,
  title,
  subtitle,
  canEdit,
  inspections,
  onOpenInspection,
  onNewInspection,
  onChecklistSaved,
  onClose,
}: {
  proponentId: number;
  title: string;
  subtitle: string;
  canEdit: boolean;
  inspections: InspectionRow[];
  onOpenInspection: (id: number) => void;
  /** Absent when the user can't schedule inspections. */
  onNewInspection?: () => void;
  onChecklistSaved: () => void;
  onClose: () => void;
}) {
  // The locator's compliance checklist, one tab per requirement category,
  // then its inspections and an Activity tab of changes made to the checklist.
  const [tab, setTab] = useState<ComplianceItem['group'] | 'INSPECTIONS' | 'ACTIVITY'>('COMPLIANCE');
  const [activityKey, setActivityKey] = useState(0);
  const [checklist, setChecklist] = useState<ComplianceItem[]>([]);
  const [checklistLoading, setChecklistLoading] = useState(true);
  // Locator uploads from the portal, grouped by checklist item.
  const [uploads, setUploads] = useState<Record<string, LocatorUpload[]>>({});
  const loadUploads = useCallback(() => {
    apiFetch(`/api/inspections/locators/${proponentId}/compliance-documents`)
      .then((j) => {
        const map: Record<string, LocatorUpload[]> = {};
        for (const d of (j.data || []) as LocatorUpload[]) (map[d.item_code] ||= []).push(d);
        setUploads(map);
      })
      .catch(() => setUploads({}));
  }, [proponentId]);
  useEffect(() => loadUploads(), [loadUploads]);
  useEffect(() => {
    let cancelled = false;
    setChecklistLoading(true);
    apiFetch(`/api/inspections/locators/${proponentId}/compliance`)
      .then((j) => {
        if (!cancelled) setChecklist(j.data || []);
      })
      .catch((err) => {
        if (!cancelled) toast.error((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setChecklistLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [proponentId]);


  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-end">
      <motion.div
        className="absolute inset-0"
        style={{ backgroundColor: 'rgba(0,0,0,.45)' }}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        onClick={onClose}
      />
      <motion.div
        className="relative z-10 h-full w-full max-w-3xl border-l shadow-2xl flex flex-col"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
      >
        <div className="px-4 py-3 border-b flex items-start justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
          <div className="min-w-0">
            <div className="text-sm font-bold truncate" style={{ color: 'var(--text)' }}>
              {title}
            </div>
            <div className="text-[11px] text-secondary truncate">{subtitle}</div>
          </div>
          <button
            className="rounded-lg p-1 border shrink-0"
            style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="px-4 flex items-center gap-1 border-b overflow-x-auto" style={{ borderColor: 'var(--border)' }}>
          {[
            ...CHECKLIST_GROUPS.map((g) => {
              // Items not applicable to this locator don't count.
              const inGroup = checklist.filter((it) => it.group === g.key && (it.applicability || 'REQUIRED') === 'REQUIRED');
              const complied = inGroup.filter((it) => it.status === 'COMPLIED').length;
              return { key: g.key, label: g.label, count: checklistLoading ? '' : `${complied}/${inGroup.length}` };
            }),
            { key: 'INSPECTIONS' as const, label: 'Inspections', count: String(inspections.length || '') },
            { key: 'ACTIVITY' as const, label: 'Activity', count: '' },
          ].map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={cn(
                'px-2.5 py-2.5 text-[12px] font-semibold border-b-2 -mb-px whitespace-nowrap inline-flex items-center gap-1.5 transition-colors',
                tab === t.key
                  ? 'border-[var(--text)] text-[var(--text)]'
                  : 'border-transparent text-secondary hover:text-[var(--text)]'
              )}
            >
              {t.label}
              {t.count ? <span className="text-[10px] font-bold opacity-60 tabular-nums">{t.count}</span> : null}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4 custom-scrollbar">
          {tab === 'ACTIVITY' ? (
            <LocatorActivity proponentId={proponentId} reloadKey={activityKey} />
          ) : tab === 'INSPECTIONS' ? (
            <LocatorInspectionList rows={inspections} onOpen={onOpenInspection} onNew={onNewInspection} />
          ) : checklistLoading ? (
            <TableSkeleton rows={6} />
          ) : (
            <LocatorChecklist
              proponentId={proponentId}
              items={checklist}
              uploads={uploads}
              group={tab}
              canEdit={canEdit}
              onSaved={(saved) => {
                setChecklist((prev) => prev.map((it) => (it.code === saved.code ? saved : it)));
                setActivityKey((k) => k + 1);
                // Complied / Not complied re-stamps the latest upload; a staff
                // upload adds one.
                loadUploads();
                onChecklistSaved();
              }}
            />
          )}
        </div>
      </motion.div>
    </div>
  );
}

/** One locator's inspections inside its drawer, newest first. */
function LocatorInspectionList({ rows, onOpen, onNew }: { rows: InspectionRow[]; onOpen: (id: number) => void; onNew?: () => void }) {
  const sorted = useMemo(
    () => [...rows].sort((a, b) => String(b.conducted_date || b.scheduled_date || '').localeCompare(String(a.conducted_date || a.scheduled_date || ''))),
    [rows]
  );
  return (
    <div className="space-y-3">
      {onNew ? (
        <div className="flex justify-end">
          <button
            className="rounded-lg px-3 py-1.5 text-[12px] font-semibold whitespace-nowrap"
            style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
            onClick={onNew}
          >
            <Plus size={13} className="inline mr-1" />
            New Inspection
          </button>
        </div>
      ) : null}
      {sorted.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheck size={40} className="opacity-40" />}
          title="No inspections yet"
          description="Inspections scheduled for this locator show up here."
        />
      ) : (
        sorted.map((r) => (
          <button
            key={r.id}
            type="button"
            className="w-full text-left rounded-xl p-3 cursor-pointer hover:bg-[var(--control-bg)]/40 transition-colors"
            style={{ border: '1px solid var(--border-subtle)' }}
            onClick={() => onOpen(r.id)}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[13px] font-semibold break-words" style={{ color: 'var(--text)' }}>
                  {r.title}
                </div>
                <div className="mt-0.5 text-[11px] text-secondary break-words">
                  {[r.inspection_type_name, r.inspector_name || r.inspector_username || 'Unassigned', fmtDate(r.conducted_date || r.scheduled_date)]
                    .filter(Boolean)
                    .join(' · ')}
                </div>
                {r.open_findings || r.open_actions ? (
                  <div className="mt-1 text-[11px]" style={{ color: r.overdue_actions ? '#ef4444' : '#f59e0b' }}>
                    {[
                      r.open_findings ? `${r.open_findings} open finding${r.open_findings === 1 ? '' : 's'}` : null,
                      r.open_actions ? `${r.open_actions} open action${r.open_actions === 1 ? '' : 's'}` : null,
                      r.overdue_actions ? `${r.overdue_actions} overdue` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                ) : null}
              </div>
              <div className="flex flex-col items-end gap-1 shrink-0">
                <Badge label={STATUS_LABELS[r.status] || r.status} styles={statusBadge(r.status)} />
                {r.result ? <Badge label={RESULT_LABELS[r.result] || r.result} styles={resultBadge(r.result)} /> : null}
              </div>
            </div>
          </button>
        ))
      )}
    </div>
  );
}

type LocatorActivityRow = {
  id: number;
  created_at: string;
  actor_name: string | null;
  actor_username: string | null;
  item: string | null;
  status: string | null;
  changes: { field: string; from?: string | null; to?: string | null }[];
};

const CHECKLIST_FIELD_LABELS: Record<string, string> = {
  particular: 'Particular',
  commitment: 'Commitment',
  actual: 'Actual',
  validity_from: 'Validity from',
  validity_to: 'Validity to',
  status: 'Status',
  remarks: 'Remarks',
  date_submitted: 'Date submitted',
};

function fmtChangeValue(field: string, v: string | null | undefined) {
  if (v == null || v === '') return '—';
  if (field === 'status') return CHECKLIST_STATUS_LABELS[v] || v;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return fmtDate(v);
  return v;
}

function fmtDateTime(v: string | null | undefined) {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-PH', { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/** History of the locator's compliance checklist edits: who changed which
 * requirement, when, and what changed. */
function LocatorActivity({ proponentId, reloadKey }: { proponentId: number; reloadKey: number }) {
  const [rows, setRows] = useState<LocatorActivityRow[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    apiFetch(`/api/inspections/locators/${proponentId}/activity`)
      .then((j) => {
        if (!cancelled) setRows(j.data || []);
      })
      .catch((err) => {
        if (!cancelled) toast.error((err as Error).message);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [proponentId, reloadKey]);

  if (loading) return <TableSkeleton rows={5} />;
  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<CalendarClock size={40} className="opacity-40" />}
        title="No activity"
        description="Changes to this locator's compliance requirements are logged here."
      />
    );
  }
  return (
    <ol className="flex flex-col gap-2">
      {rows.map((a) => (
        <li key={a.id} className="rounded-xl border px-3 py-2.5 text-[12px]" style={{ borderColor: CHECKLIST_LINE }}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="font-semibold truncate" style={{ color: 'var(--text)' }}>
                {a.item || 'Compliance requirement'}
              </div>
              <div className="text-[10px] text-secondary mt-0.5">
                {a.actor_name || a.actor_username || 'System'} · {fmtDateTime(a.created_at)}
              </div>
            </div>
            {a.status ? (
              <Badge label={(CHECKLIST_STATUS_LABELS[a.status] || a.status).toUpperCase()} styles={checklistBadge(a.status)} />
            ) : null}
          </div>
          {a.changes.length > 0 ? (
            <ul className="mt-1.5 space-y-0.5 text-[11px] text-secondary">
              {a.changes.map((c) => (
                <li key={c.field}>
                  <span className="font-medium" style={{ color: 'var(--text)' }}>
                    {CHECKLIST_FIELD_LABELS[c.field] || c.field}:
                  </span>{' '}
                  {fmtChangeValue(c.field, c.from)} → {fmtChangeValue(c.field, c.to)}
                </li>
              ))}
            </ul>
          ) : null}
        </li>
      ))}
    </ol>
  );
}

type Perms ={ canAdd: boolean; canEdit: boolean; canDelete: boolean };
type RunFn = (fn: () => Promise<unknown>, successMsg?: string) => Promise<void>;

const DETAIL_TABS = ['Overview', 'Findings', 'Corrective Actions', 'Reports', 'Activity'] as const;
type DetailTab = (typeof DETAIL_TABS)[number];

function InspectionDetail({
  inspectionId,
  meta,
  perms,
  onClose,
  onMutated,
}: {
  inspectionId: number;
  meta: Meta;
  perms: Perms;
  onClose: () => void;
  onMutated: () => void;
}) {
  const [data, setData] = useState<DetailPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<DetailTab>('Overview');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const json = await apiFetch(`/api/inspections/${inspectionId}`);
    setData(json.data);
  }, [inspectionId]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        await load();
      } catch (err) {
        if (!cancelled) toast.error((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [load]);

  const run = useCallback<RunFn>(
    async (fn, successMsg) => {
      setBusy(true);
      try {
        await fn();
        await load();
        onMutated();
        if (successMsg) toast.success(successMsg);
      } catch (err) {
        toast.error((err as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [load, onMutated]
  );

  const i = data?.inspection;

  return (
    <div className="fixed inset-0 z-50 flex items-stretch justify-end">
      <motion.div
        className="absolute inset-0"
        style={{ backgroundColor: 'rgba(0,0,0,.45)' }}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        onClick={onClose}
      />
      <motion.div
        className="relative z-10 h-full w-full max-w-3xl border-l shadow-2xl flex flex-col"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        initial={{ x: '100%' }}
        animate={{ x: 0 }}
        exit={{ x: '100%' }}
        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
      >
        <div className="px-4 py-3 border-b flex items-start justify-between gap-3" style={{ borderColor: 'var(--border)' }}>
          <div>
            <div className="text-sm font-bold" style={{ color: 'var(--text)' }}>
              {i ? i.title : 'Inspection'}
            </div>
            <div className="text-[11px] text-secondary">
              {i ? `${i.proponent_name || '—'} · ${i.inspection_type_name || i.inspection_type_code || 'Inspection'}` : ''}
            </div>
          </div>
          <div className="flex items-center gap-2">
            {i ? <Badge label={STATUS_LABELS[i.status] || i.status} styles={statusBadge(i.status)} /> : null}
            <button
              className="rounded-lg p-1 border"
              style={{ borderColor: 'var(--border)', color: 'var(--text-muted)' }}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="px-4 pt-2 border-b flex gap-1 tab-strip-scroll" style={{ borderColor: 'var(--border)' }}>
          {DETAIL_TABS.map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={cn(
                'px-3 py-2 text-[12px] font-semibold border-b-2 -mb-px whitespace-nowrap transition-colors',
                tab === t ? 'border-[var(--text)] text-[var(--text)]' : 'border-transparent text-secondary hover:text-[var(--text)]'
              )}
            >
              {t}
              {t === 'Findings' && data?.findings.length ? ` (${data.findings.length})` : ''}
              {t === 'Corrective Actions' && data?.corrective_actions.length ? ` (${data.corrective_actions.length})` : ''}
            </button>
          ))}
        </div>

        <div className="flex-1 overflow-y-auto p-4 custom-scrollbar">
          {loading || !data ? (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="animate-spin text-secondary" />
            </div>
          ) : tab === 'Overview' ? (
            <OverviewTab data={data} meta={meta} perms={perms} busy={busy} run={run} />
          ) : tab === 'Findings' ? (
            <FindingsTab data={data} perms={perms} busy={busy} run={run} />
          ) : tab === 'Corrective Actions' ? (
            <ActionsTab data={data} perms={perms} busy={busy} run={run} />
          ) : tab === 'Reports' ? (
            <ReportsTab data={data} perms={perms} busy={busy} run={run} />
          ) : (
            <ActivityTab data={data} />
          )}
        </div>
      </motion.div>
    </div>
  );
}

function OverviewTab({
  data,
  meta,
  perms,
  busy,
  run,
}: {
  data: DetailPayload;
  meta: Meta;
  perms: Perms;
  busy: boolean;
  run: RunFn;
}) {
  const i = data.inspection;
  const [inspectorId, setInspectorId] = useState(i.assigned_inspector_id ? String(i.assigned_inspector_id) : '');
  const [result, setResult] = useState(i.result || 'PASSED');
  const [summary, setSummary] = useState(i.summary || '');
  const [validityFrom, setValidityFrom] = useState(ymdOf(i.validity_from));
  const [validityTo, setValidityTo] = useState(ymdOf(i.validity_to));
  const validityInvalid = Boolean(validityFrom && validityTo && validityTo < validityFrom);
  const validityChanged = validityFrom !== ymdOf(i.validity_from) || validityTo !== ymdOf(i.validity_to);
  const vState = validityState(i.validity_to);
  // The Compliance Requirement this inspection covers. Older inspections
  // carry a retired inspection type instead and start blank here.
  const isLegacyType = Boolean(i.inspection_type_code && !i.inspection_category);
  const currentReq = isLegacyType ? '' : i.inspection_type_code || '';
  const [requirement, setRequirement] = useState(currentReq);

  return (
    <div className="flex flex-col gap-4">
      <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
        <div className="text-[11px] font-bold uppercase tracking-wide text-secondary mb-2">Requirement inspected</div>
        {isLegacyType ? (
          <p className="mb-2 text-[11px]" style={{ color: '#f59e0b' }}>
            This inspection was created with the retired inspection type "{i.inspection_type_name || i.inspection_type_code}".
            Choose the compliance requirement it covers.
          </p>
        ) : null}
        <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
          <div className="flex-1">
            <AppSelect
              compact
              placeholder="Select requirement…"
              value={requirement}
              onChange={setRequirement}
              options={meta.types.map((t) => ({
                value: t.code,
                label: `${CHECKLIST_GROUP_LABEL[t.category] || t.category} · ${t.name}`,
              }))}
            />
          </div>
          <button
            className="rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
            disabled={busy || !perms.canEdit || !requirement || requirement === currentReq}
            onClick={() =>
              run(
                () =>
                  apiFetch(`/api/inspections/${i.id}`, {
                    method: 'PUT',
                    body: JSON.stringify({ inspection_type_code: requirement }),
                  }),
                'Requirement saved'
              )
            }
          >
            Save
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 text-[12px]">
        <InfoCell label="Status" value={STATUS_LABELS[i.status] || i.status} />
        <InfoCell label="Result" value={i.result ? RESULT_LABELS[i.result] || i.result : '—'} />
        <InfoCell label="Scheduled" value={fmtDate(i.scheduled_date)} />
        <InfoCell label="Conducted" value={fmtDate(i.conducted_date)} />
        <div className="col-span-2">
          <InfoCell
            label="Validity"
            value={
              fmtValidity(i.validity_from, i.validity_to) ? (
                <span style={{ color: VALIDITY_COLOR[vState || 'valid'] }}>
                  {fmtValidity(i.validity_from, i.validity_to)}
                  {vState === 'expired' ? ' · Expired' : vState === 'expiring' ? ' · Expiring soon' : ''}
                </span>
              ) : (
                '—'
              )
            }
          />
        </div>
      </div>

      <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
        <div className="text-[11px] font-bold uppercase tracking-wide text-secondary mb-2">Validity</div>
        <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
          <div className="flex-1 grid grid-cols-2 gap-2">
            <Field label="From">
              <DatePicker
                mode="single"
                bordered
                fullWidth
                placeholder="Start date"
                value={parseYmd(validityFrom)}
                onChange={(d: Date | null) => setValidityFrom(toYmd(d))}
              />
            </Field>
            <Field label="To">
              <DatePicker
                mode="single"
                bordered
                fullWidth
                placeholder="End date"
                value={parseYmd(validityTo)}
                onChange={(d: Date | null) => setValidityTo(toYmd(d))}
              />
            </Field>
          </div>
          <button
            className="rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
            disabled={busy || !perms.canEdit || !validityChanged || validityInvalid}
            onClick={() =>
              run(
                () =>
                  apiFetch(`/api/inspections/${i.id}`, {
                    method: 'PUT',
                    body: JSON.stringify({ validity_from: validityFrom || null, validity_to: validityTo || null }),
                  }),
                'Validity saved'
              )
            }
          >
            Save
          </button>
        </div>
        {validityInvalid ? (
          <p className="mt-1.5 text-[11px]" style={{ color: '#ef4444' }}>
            The end date can't be before the start date.
          </p>
        ) : null}
      </div>

      <div className="rounded-xl border p-3" style={{ borderColor: 'var(--border)' }}>
        <div className="text-[11px] font-bold uppercase tracking-wide text-secondary mb-2">Assign inspector</div>
        <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
          <div className="flex-1">
            <AppSelect
              compact
              placeholder="Select inspector…"
              value={inspectorId}
              onChange={setInspectorId}
              options={meta.inspectors.map((e) => ({ value: String(e.id), label: e.full_name || e.username }))}
            />
          </div>
          <button
            className="rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
            disabled={busy || !perms.canEdit || !inspectorId}
            onClick={() =>
              run(
                () =>
                  apiFetch(`/api/inspections/${i.id}/assign`, {
                    method: 'PATCH',
                    body: JSON.stringify({ inspector_id: Number(inspectorId) }),
                  }),
                'Inspector assigned'
              )
            }
          >
            <UserCheck size={13} className="inline mr-1" /> Assign
          </button>
        </div>
      </div>

      <div className="rounded-xl border p-3 flex flex-wrap gap-2" style={{ borderColor: 'var(--border)' }}>
        <div className="w-full text-[11px] font-bold uppercase tracking-wide text-secondary mb-1">Status</div>
        {['SCHEDULED', 'IN_PROGRESS', 'CANCELLED'].map((s) => (
          <button
            key={s}
            className={cn(
              'rounded-lg px-3 py-1.5 text-[12px] font-semibold border disabled:opacity-40',
              i.status === s && 'ring-1 ring-[var(--text)]'
            )}
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            disabled={busy || !perms.canEdit || i.status === s}
            onClick={() =>
              run(
                () => apiFetch(`/api/inspections/${i.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: s }) }),
                `Status: ${STATUS_LABELS[s]}`
              )
            }
          >
            {STATUS_LABELS[s]}
          </button>
        ))}
      </div>

      <div className="rounded-xl border p-3 flex flex-col gap-2" style={{ borderColor: 'var(--border)' }}>
        <div className="text-[11px] font-bold uppercase tracking-wide text-secondary">Complete inspection</div>
        <Field label="Result">
          <AppSelect
            compact
            isClearable={false}
            value={result}
            onChange={setResult}
            options={RESULTS.map((r) => ({ value: r, label: RESULT_LABELS[r] }))}
          />
        </Field>
        <Field label="Summary">
          <textarea
            className={cn(inputCls, 'min-h-[64px] resize-y')}
            value={summary}
            onChange={(e) => setSummary(e.target.value)}
          />
        </Field>
        <div className="flex justify-end">
          <button
            className="rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
            disabled={busy || !perms.canEdit}
            onClick={() =>
              run(
                () =>
                  apiFetch(`/api/inspections/${i.id}/result`, {
                    method: 'PATCH',
                    body: JSON.stringify({ result, summary: summary.trim() }),
                  }),
                'Inspection completed'
              )
            }
          >
            Mark completed
          </button>
        </div>
      </div>
    </div>
  );
}

const CHECKLIST_GROUPS = [
  { key: 'COMPLIANCE', label: 'Compliance' },
  { key: 'PERMITS', label: 'Permits & Clearances' },
  { key: 'PERFORMANCE', label: 'Performance Commitment' },
] as const;

/** Hairline for the checklist and activity lists: --border is nearly the
 * surface colour in dark mode, so this derives from the text colour instead. */
const CHECKLIST_LINE = 'color-mix(in oklab, var(--text) 12%, transparent)';
const EDITOR_FIELD = 'bg-[var(--input-bg)]';
/** Same white field box as Particular/Remarks, for the date pickers and select. */
const FIELD_BOX = 'rounded-lg bg-[var(--input-bg)]';

const CHECKLIST_GROUP_LABEL: Record<string, string> = {
  COMPLIANCE: 'Compliance',
  PERMITS: 'Permits & Clearances',
  PERFORMANCE: 'Performance Commitment',
};

/** Documents (the checklist): Needs action when anything is Not complied or
 * expired, Complete when every applicable item is Complied, else In progress. */
function docStateOf(l: LocatorComplianceRow) {
  if (l.not_complied > 0 || l.expired > 0)
    return { key: 'NEEDS_ACTION', label: 'Needs action', styles: resultBadge('FAILED') };
  if (l.status === 'COMPLETED') return { key: 'COMPLETE', label: 'Complete', styles: resultBadge('PASSED') };
  return { key: 'IN_PROGRESS', label: 'In progress', styles: statusBadge('IN_PROGRESS') };
}

/** Inspections: At risk (failed or overdue action), Monitoring (open findings
 * or actions), else No issues. */
function standingOf(r: Summary['by_proponent'][number]) {
  return r.overdue_actions > 0 || r.failed_inspections > 0
    ? { label: 'At risk', styles: resultBadge('FAILED') }
    : r.open_findings > 0 || r.open_actions > 0
      ? { label: 'Monitoring', styles: resultBadge('PASSED_WITH_FINDINGS') }
      : { label: 'No issues', styles: resultBadge('PASSED') };
}

const CHECKLIST_STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pending',
  SUBMITTED: 'Submitted',
  COMPLIED: 'Complied',
  NOT_COMPLIED: 'Not complied',
};

function checklistBadge(status: string) {
  switch (status) {
    case 'COMPLIED':
      return { bg: 'rgba(16,185,129,.14)', color: '#10b981', border: 'rgba(16,185,129,.38)' };
    case 'SUBMITTED':
      return { bg: 'rgba(59,130,246,.14)', color: '#3b82f6', border: 'rgba(59,130,246,.38)' };
    case 'NOT_COMPLIED':
      return { bg: 'rgba(239,68,68,.14)', color: '#ef4444', border: 'rgba(239,68,68,.38)' };
    default:
      return { bg: 'rgba(148,163,184,.14)', color: '#94a3b8', border: 'rgba(148,163,184,.28)' };
  }
}

/** One group of the locator's legacy BRIDGE compliance checklist: fixed
 * requirements, each with Particular (or Commitment/Actual), Validity,
 * Status, Remarks and Date Submitted. Rows read as a summary; Edit opens that
 * one row's form in place. */
function LocatorChecklist({
  proponentId,
  items,
  uploads,
  group,
  canEdit,
  onSaved,
}: {
  proponentId: number;
  items: ComplianceItem[];
  uploads: Record<string, LocatorUpload[]>;
  group: ComplianceItem['group'];
  canEdit: boolean;
  onSaved: (item: ComplianceItem) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  useEffect(() => setEditing(null), [group]);
  const visible = items.filter((it) => it.group === group);
  // Items not applicable to this locator sit in their own section below the
  // applicable list, with the reason, instead of mixed in.
  const required = visible.filter((it) => (it.applicability || 'REQUIRED') === 'REQUIRED');
  const notRequired = visible.filter((it) => (it.applicability || 'REQUIRED') !== 'REQUIRED');

  const renderList = (list: ComplianceItem[]) => (
    <div className="rounded-xl border overflow-hidden" style={{ borderColor: CHECKLIST_LINE }}>
      {list.map((it, idx) => (
        <div key={it.code} style={idx > 0 ? { borderTop: `1px solid ${CHECKLIST_LINE}` } : undefined}>
          {editing === it.code ? (
            <ChecklistEditor
              item={it}
              proponentId={proponentId}
              onSaved={(saved) => {
                onSaved(saved);
                setEditing(null);
              }}
              onCancel={() => setEditing(null)}
            />
          ) : (
            <ChecklistRow
              item={it}
              uploads={uploads[it.code] || []}
              canEdit={canEdit}
              onEdit={() => setEditing(it.code)}
              proponentId={proponentId}
              onUploaded={onSaved}
            />
          )}
        </div>
      ))}
    </div>
  );

  return (
    <div className="flex flex-col gap-3">
      <p className="text-[11px] text-secondary">
        {group === 'PERFORMANCE'
          ? 'Commitments the locator made, against what they actually delivered.'
          : 'Required documents for this locator. Record what was submitted, how long it is valid, and whether it complies.'}
      </p>

      {required.length ? (
        renderList(required)
      ) : (
        <p className="text-[11px] text-secondary">Nothing in this group is required for this locator.</p>
      )}

      {notRequired.length ? (
        <div className="mt-2 flex flex-col gap-2">
          <div className="flex items-center gap-2">
            <div className="text-[10px] font-bold uppercase tracking-widest text-secondary">
              Not applicable to this locator
            </div>
            <span className="text-[11px] font-semibold tabular-nums text-secondary">{notRequired.length}</span>
          </div>
          <p className="-mt-1 text-[11px] text-secondary">
            Not counted toward this locator’s compliance, reminders or the dashboard. Use Update to make one Applicable again.
          </p>
          {renderList(notRequired)}
        </div>
      ) : null}
    </div>
  );
}

function ChecklistRow({
  item,
  uploads,
  canEdit,
  onEdit,
  proponentId,
  onUploaded,
}: {
  item: ComplianceItem;
  uploads: LocatorUpload[];
  canEdit: boolean;
  onEdit: () => void;
  proponentId: number;
  onUploaded: (item: ComplianceItem) => void;
}) {
  const [showEarlier, setShowEarlier] = useState(false);
  const [uploading, setUploading] = useState(false);
  const latest = uploads[0] || null;
  const openUpload = (u: LocatorUpload) =>
    window.open(`/api/inspections/compliance-documents/${u.id}/download?view=1`, '_blank');
  const validity = fmtValidity(item.validity_from, item.validity_to);
  const vState = validityState(item.validity_to);
  const isPerformance = item.group === 'PERFORMANCE';
  const applicability = item.applicability || 'REQUIRED';
  return (
    <div
      className="flex flex-col sm:flex-row sm:items-start gap-2 sm:gap-3 px-3 py-3"
      style={applicability === 'NOT_APPLICABLE' ? { opacity: 0.55 } : undefined}
    >
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-[13px] font-semibold" style={{ color: 'var(--text)' }}>
          {item.name}
          {applicability !== 'REQUIRED' ? (
            <span
              className="rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide"
              style={{ color: 'var(--text-muted)', border: '1px solid var(--border)' }}
            >
              {APPLICABILITY_LABELS[applicability] || applicability}
            </span>
          ) : null}
        </div>

        {isPerformance ? (
          item.commitment || item.actual ? (
            <div className="mt-0.5 text-[11px] text-secondary">
              Commitment: <span style={{ color: 'var(--text)' }}>{item.commitment || '—'}</span> · Actual:{' '}
              <span style={{ color: 'var(--text)' }}>{item.actual || '—'}</span>
            </div>
          ) : null
        ) : item.group !== 'PERMITS' && item.particular ? (
          <div className="mt-0.5 text-[11px] text-secondary line-clamp-2">{item.particular}</div>
        ) : null}
        {item.remarks ? (
          <div className="mt-0.5 text-[11px] text-secondary italic line-clamp-2">Remarks: {item.remarks}</div>
        ) : null}
        <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px]">
          <span style={{ color: validity ? VALIDITY_COLOR[vState || 'valid'] || 'var(--text-secondary)' : 'var(--text-secondary)' }}>
            Validity: {validity || '—'}
            {vState === 'expired' ? ' · Expired' : vState === 'expiring' ? ' · Expiring soon' : ''}
          </span>
          <span className="text-secondary">Submitted: {fmtDate(item.date_submitted)}</span>
        </div>
        {latest ? (
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px]">
            <button
              type="button"
              onClick={() => openUpload(latest)}
              className="inline-flex min-w-0 items-center gap-1 hover:underline cursor-pointer"
              style={{ color: 'var(--text)' }}
              title="Uploaded by the locator — open to review"
            >
              <FileText size={12} className="shrink-0" />
              <span className="truncate max-w-[240px]">{latest.original_file_name || latest.file_name}</span>
            </button>
            <span className="font-semibold" style={{ color: (UPLOAD_STATUS[latest.status] || UPLOAD_STATUS.SUBMITTED).color }}>
              {(UPLOAD_STATUS[latest.status] || UPLOAD_STATUS.SUBMITTED).label}
            </span>
            <span className="text-secondary">· {fmtDate(latest.uploaded_at)} · {uploadedBy(latest)}</span>
            {uploads.length > 1 ? (
              <button
                type="button"
                onClick={() => setShowEarlier((v) => !v)}
                className="text-secondary underline cursor-pointer"
              >
                {showEarlier ? 'Hide' : `${uploads.length - 1} earlier`}
              </button>
            ) : null}
          </div>
        ) : null}
        {showEarlier ? (
          <div className="mt-1 space-y-0.5 pl-4">
            {uploads.slice(1).map((u) => (
              <div key={u.id} className="flex flex-wrap items-center gap-x-2 text-[11px] text-secondary">
                <button type="button" onClick={() => openUpload(u)} className="hover:underline cursor-pointer truncate max-w-[220px]">
                  {u.original_file_name || u.file_name}
                </button>
                <span>· {fmtDate(u.uploaded_at)} · {uploadedBy(u)}</span>
                <span>· valid until {fmtDate(u.validity_to)}</span>
                <span style={{ color: (UPLOAD_STATUS[u.status] || UPLOAD_STATUS.SUBMITTED).color }}>
                  · {(UPLOAD_STATUS[u.status] || UPLOAD_STATUS.SUBMITTED).label}
                </span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
      <div className="flex items-center gap-1.5 shrink-0">
        <Badge label={(CHECKLIST_STATUS_LABELS[item.status] || item.status).toUpperCase()} styles={checklistBadge(item.status)} />
        {canEdit && applicability !== 'NOT_APPLICABLE' ? (
          <button
            type="button"
            className="ml-1 inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--control-bg)', color: 'var(--text)' }}
            onClick={() => setUploading(true)}
            title="Upload a document for this locator (walk-in, emailed or paper copy)"
          >
            <Upload size={12} />
            Upload
          </button>
        ) : null}
        {canEdit ? (
          <button
            type="button"
            className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--control-bg)', color: 'var(--text)' }}
            onClick={onEdit}
          >
            <Pencil size={12} />
            Update
          </button>
        ) : null}
      </div>
      {uploading ? (
        <StaffUploadDialog
          item={item}
          proponentId={proponentId}
          onClose={() => setUploading(false)}
          onUploaded={(saved) => {
            setUploading(false);
            onUploaded(saved);
          }}
        />
      ) : null}
    </div>
  );
}

const STAFF_UPLOAD_MAX_MB = 50;
const STAFF_UPLOAD_EXTENSIONS = ['.pdf', '.doc', '.docx', '.xls', '.xlsx'];

/** Compliance Officer uploads a document on the locator's behalf (walk-in,
 * emailed or paper copy; locators without a portal login). Same rules and
 * history as a portal upload. "Mark as Complied" records it as already
 * reviewed — otherwise it waits as Submitted like a portal upload. */
function StaffUploadDialog({
  item,
  proponentId,
  onClose,
  onUploaded,
}: {
  item: ComplianceItem;
  proponentId: number;
  onClose: () => void;
  onUploaded: (item: ComplianceItem) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [validFrom, setValidFrom] = useState('');
  const [validTo, setValidTo] = useState('');
  const [markComplied, setMarkComplied] = useState(true);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);

  const problem = (f: File) => {
    const name = f.name.toLowerCase();
    if (!STAFF_UPLOAD_EXTENSIONS.some((ext) => name.endsWith(ext))) return 'Only PDF, Word or Excel documents are allowed.';
    if (f.size > STAFF_UPLOAD_MAX_MB * 1024 * 1024) return `File is too large (max ${STAFF_UPLOAD_MAX_MB} MB).`;
    return null;
  };
  const validityInvalid = Boolean(validFrom && validTo && validTo < validFrom);

  const submit = async () => {
    if (!file) return;
    const p = problem(file);
    if (p) return toast.error(p);
    setBusy(true);
    try {
      const body = new FormData();
      body.append('file', file);
      if (validFrom) body.append('validity_from', validFrom);
      if (validTo) body.append('validity_to', validTo);
      if (markComplied) body.append('mark_complied', '1');
      if (remarks.trim()) body.append('remarks', remarks.trim());
      const res = await fetch(`/api/inspections/locators/${proponentId}/compliance/${encodeURIComponent(item.code)}/documents`, {
        method: 'POST',
        credentials: 'include',
        body,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json?.success === false) throw new Error(json?.message || 'Upload failed');
      toast.success(markComplied ? `${item.name} uploaded and marked Complied` : `${item.name} uploaded`);
      if (json?.data?.item) onUploaded(json.data.item);
      else onClose();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-4" style={{ backgroundColor: 'rgba(0,0,0,.5)' }} role="dialog" aria-modal="true">
      <div className="w-full max-w-md rounded-2xl border p-5 shadow-2xl" style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)', color: 'var(--text)' }}>
        <div className="flex items-start justify-between gap-2 mb-1">
          <h3 className="text-sm font-bold">Upload for locator: {item.name}</h3>
          <button type="button" onClick={onClose} className="p-1 rounded text-secondary" aria-label="Close">
            <X size={16} />
          </button>
        </div>
        <p className="text-[11px] text-secondary mb-4">
          For walk-in, emailed or paper copies. PDF, Word or Excel · up to {STAFF_UPLOAD_MAX_MB} MB. Earlier files stay in the history.
        </p>

        <input
          type="file"
          accept={STAFF_UPLOAD_EXTENSIONS.join(',')}
          onChange={(e) => {
            const f = e.target.files?.[0] ?? null;
            if (f && problem(f)) {
              toast.error(problem(f));
              e.target.value = '';
              return;
            }
            setFile(f);
          }}
          className="block w-full text-xs text-secondary file:mr-2 file:rounded-md file:border-0 file:px-3 file:py-1.5 file:text-xs file:font-semibold"
        />

        <div className="mt-4 grid grid-cols-2 gap-3">
          <Field label="Validity from">
            <div className={FIELD_BOX}>
              <DatePicker mode="single" bordered fullWidth placeholder="Start" value={parseYmd(validFrom)} onChange={(d: Date | null) => setValidFrom(toYmd(d))} />
            </div>
          </Field>
          <Field label="Validity to">
            <div className={FIELD_BOX}>
              <DatePicker mode="single" bordered fullWidth placeholder="End" value={parseYmd(validTo)} onChange={(d: Date | null) => setValidTo(toYmd(d))} />
            </div>
          </Field>
        </div>
        {validityInvalid ? (
          <p className="mt-1 text-[11px]" style={{ color: '#ef4444' }}>
            The validity end date can't be before its start date.
          </p>
        ) : null}

        <label className="mt-4 flex items-start gap-2 text-[12px] cursor-pointer">
          <input type="checkbox" className="mt-0.5" checked={markComplied} onChange={(e) => setMarkComplied(e.target.checked)} />
          <span>
            <span className="font-semibold">Mark as Complied</span>
            <span className="block text-[11px] text-secondary">I've reviewed this document. Leave unchecked to keep it as Submitted for review.</span>
          </span>
        </label>

        <div className="mt-3">
          <Field label="Remarks">
            <textarea
              className={cn(inputCls, EDITOR_FIELD, 'min-h-[48px] resize-y')}
              value={remarks}
              onChange={(e) => setRemarks(e.target.value)}
              placeholder="e.g. received at the office (walk-in)"
            />
          </Field>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-lg border px-4 py-2 text-xs font-semibold" style={{ borderColor: 'var(--border)' }}>
            Cancel
          </button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={!file || busy || validityInvalid}
            className="inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
          >
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
            {busy ? 'Uploading…' : 'Upload'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}

function ChecklistEditor({
  item,
  proponentId,
  onSaved,
  onCancel,
}: {
  item: ComplianceItem;
  proponentId: number;
  onSaved: (item: ComplianceItem) => void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({
    particular: item.particular || '',
    commitment: item.commitment || '',
    actual: item.actual || '',
    validity_from: ymdOf(item.validity_from),
    validity_to: ymdOf(item.validity_to),
    status: item.status || 'PENDING',
    remarks: item.remarks || '',
    date_submitted: ymdOf(item.date_submitted),
    applicability: item.applicability || 'REQUIRED',
  });
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const notApplicable = form.applicability === 'NOT_APPLICABLE';
  const validityInvalid =
    !notApplicable && Boolean(form.validity_from && form.validity_to && form.validity_to < form.validity_from);
  // Not applicable needs a reason — the Remarks field is that reason.
  const needsReason = notApplicable && !form.remarks.trim();
  const isPerformance = item.group === 'PERFORMANCE';

  const save = async () => {
    setBusy(true);
    try {
      const json = await apiFetch(`/api/inspections/locators/${proponentId}/compliance/${item.code}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...form,
          validity_from: form.validity_from || null,
          validity_to: form.validity_to || null,
          date_submitted: form.date_submitted || null,
        }),
      });
      toast.success(`${item.name} saved`);
      onSaved(json.data);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const dateField = (label: string, key: 'validity_from' | 'validity_to' | 'date_submitted', placeholder: string) => (
    <Field label={label}>
      <div className={FIELD_BOX}>
        <DatePicker
          mode="single"
          bordered
          fullWidth
          placeholder={placeholder}
          value={parseYmd(form[key])}
          onChange={(d: Date | null) => set({ [key]: toYmd(d) } as Partial<typeof form>)}
        />
      </div>
    </Field>
  );

  return (
    // Page background behind the form so its fields stand out in both themes.
    <div className="px-3 py-3 flex flex-col gap-3" style={{ backgroundColor: 'var(--background)' }}>
      <div className="text-[13px] font-semibold" style={{ color: 'var(--text)' }}>
        {item.name}
      </div>

      {/* Row 1: does it apply, where it stands, when it came in. */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <Field label="Applies to this locator">
          <div className={FIELD_BOX}>
            <AppSelect
              compact
              isClearable={false}
              value={form.applicability}
              onChange={(v) => set({ applicability: v || 'REQUIRED' })}
              options={Object.entries(APPLICABILITY_LABELS).map(([value, label]) => ({ value, label }))}
            />
          </div>
        </Field>
        {notApplicable ? (
          <p className="sm:col-span-2 self-end pb-1.5 text-[11px] text-secondary">
            Moves to “Not applicable to this locator” and stops counting toward compliance, reminders and the dashboard.
          </p>
        ) : (
          <>
            <Field label="Status">
              <div className={FIELD_BOX}>
                <AppSelect
                  compact
                  isClearable={false}
                  value={form.status}
                  onChange={(v) => set({ status: v || 'PENDING' })}
                  options={Object.entries(CHECKLIST_STATUS_LABELS).map(([value, label]) => ({ value, label }))}
                />
              </div>
            </Field>
            {dateField('Date submitted', 'date_submitted', 'Select date')}
          </>
        )}
      </div>

      {notApplicable ? null : (
        <>
          {/* Row 2: what was submitted. */}
          {isPerformance ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <Field label="Commitment">
                <input className={cn(inputCls, EDITOR_FIELD)} value={form.commitment} onChange={(e) => set({ commitment: e.target.value })} />
              </Field>
              <Field label="Actual">
                <input className={cn(inputCls, EDITOR_FIELD)} value={form.actual} onChange={(e) => set({ actual: e.target.value })} />
              </Field>
            </div>
          ) : item.group === 'PERMITS' ? null : (
            <Field label="Particular">
              <textarea
                className={cn(inputCls, EDITOR_FIELD, 'min-h-[52px] resize-y')}
                value={form.particular}
                onChange={(e) => set({ particular: e.target.value })}
                placeholder="e.g. policy / document no., coverage, issuing office"
              />
            </Field>
          )}

          {/* Row 3: how long it is valid. */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {dateField('Validity from', 'validity_from', 'Start')}
            {dateField('Validity to', 'validity_to', 'End')}
          </div>
          {validityInvalid ? (
            <p className="-mt-1.5 text-[11px]" style={{ color: '#ef4444' }}>
              The validity end date can't be before its start date.
            </p>
          ) : null}
        </>
      )}

      {/* Row 4: remarks — doubles as the reason when Not applicable. */}
      <Field label={notApplicable ? 'Remarks (reason) *' : 'Remarks'}>
        <textarea
          className={cn(inputCls, EDITOR_FIELD, 'min-h-[52px] resize-y')}
          value={form.remarks}
          onChange={(e) => set({ remarks: e.target.value })}
          placeholder={notApplicable ? 'Why this doesn’t apply, e.g. office tenant — no operations on site' : undefined}
        />
      </Field>

      <div className="flex justify-end gap-2">
        <button
          type="button"
          className="rounded-lg border px-3 py-1.5 text-[12px] font-semibold"
          style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
          onClick={onCancel}
          disabled={busy}
        >
          Cancel
        </button>
        <button
          type="button"
          className="rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
          style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
          disabled={busy || validityInvalid || needsReason}
          title={needsReason ? 'Add a reason in Remarks' : undefined}
          onClick={save}
        >
          Save
        </button>
      </div>
    </div>
  );
}

function InfoCell({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="rounded-lg border px-2.5 py-1.5" style={{ borderColor: 'var(--border)' }}>
      <div className="text-[10px] uppercase tracking-wide text-secondary">{label}</div>
      <div className="font-semibold text-[13px]">{value}</div>
    </div>
  );
}

function FindingsTab({ data, perms, busy, run }: { data: DetailPayload; perms: Perms; busy: boolean; run: RunFn }) {
  const id = data.inspection.id;
  const [form, setForm] = useState({ category: '', severity: '', description: '', recommendation: '' });

  const add = () =>
    run(async () => {
      await apiFetch(`/api/inspections/${id}/findings`, {
        method: 'POST',
        body: JSON.stringify({
          category: form.category.trim() || null,
          severity: form.severity || null,
          description: form.description.trim(),
          recommendation: form.recommendation.trim() || null,
        }),
      });
      setForm({ category: '', severity: '', description: '', recommendation: '' });
    }, 'Finding recorded');

  return (
    <div className="flex flex-col gap-3">
      {data.findings.length === 0 ? (
        <EmptyState
          icon={<FileText size={40} className="opacity-40" />}
          title="No findings"
          description="Record inspection findings and recommendations here."
        />
      ) : (
        data.findings.map((f) => (
          <div key={f.id} className="rounded-xl border p-2.5" style={{ borderColor: 'var(--border)' }}>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 flex-wrap">
                {f.category ? <span className="text-[11px] font-semibold">{f.category}</span> : null}
                {f.severity ? <span className="text-[10px] text-secondary">· {f.severity}</span> : null}
                <Badge
                  label={f.status}
                  styles={
                    f.status === 'RESOLVED'
                      ? resultBadge('PASSED')
                      : f.status === 'WAIVED'
                        ? { bg: 'rgba(148,163,184,.14)', color: '#94a3b8', border: 'rgba(148,163,184,.28)' }
                        : resultBadge('PASSED_WITH_FINDINGS')
                  }
                />
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {perms.canEdit && f.status === 'OPEN' ? (
                  <button
                    className="rounded-lg px-2 py-0.5 text-[11px] border disabled:opacity-40"
                    style={{ borderColor: 'var(--border)' }}
                    disabled={busy}
                    onClick={() =>
                      run(
                        () =>
                          apiFetch(`/api/inspections/findings/${f.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({ status: 'RESOLVED' }),
                          }),
                        'Finding resolved'
                      )
                    }
                  >
                    Resolve
                  </button>
                ) : null}
                {perms.canDelete ? (
                  <button
                    className="text-secondary hover:text-red-500 disabled:opacity-40"
                    disabled={busy}
                    onClick={() =>
                      run(() => apiFetch(`/api/inspections/findings/${f.id}`, { method: 'DELETE' }), 'Finding deleted')
                    }
                  >
                    <Trash2 size={13} />
                  </button>
                ) : null}
              </div>
            </div>
            <div className="text-[13px] mt-1">{f.description}</div>
            {f.recommendation ? (
              <div className="text-[12px] text-secondary mt-1">
                <span className="font-semibold">Recommendation: </span>
                {f.recommendation}
              </div>
            ) : null}
          </div>
        ))
      )}

      {perms.canAdd ? (
        <div className="rounded-xl border p-3 flex flex-col gap-2" style={{ borderColor: 'var(--border)' }}>
          <div className="text-[11px] font-bold uppercase tracking-wide text-secondary">Add finding</div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Category">
              <input
                className={inputCls}
                value={form.category}
                onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                placeholder="e.g. Structural, Documentary"
              />
            </Field>
            <Field label="Severity">
              <AppSelect
                compact
                value={form.severity}
                onChange={(v) => setForm((f) => ({ ...f, severity: v }))}
                options={SEVERITIES.map((s) => ({ value: s, label: s }))}
              />
            </Field>
          </div>
          <Field label="Description">
            <textarea
              className={cn(inputCls, 'min-h-[56px] resize-y')}
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            />
          </Field>
          <Field label="Recommendation">
            <textarea
              className={cn(inputCls, 'min-h-[48px] resize-y')}
              value={form.recommendation}
              onChange={(e) => setForm((f) => ({ ...f, recommendation: e.target.value }))}
            />
          </Field>
          <div className="flex justify-end">
            <button
              className="rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
              style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
              disabled={busy || !form.description.trim()}
              onClick={add}
            >
              <Plus size={13} className="inline mr-1" /> Record
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ActionsTab({ data, perms, busy, run }: { data: DetailPayload; perms: Perms; busy: boolean; run: RunFn }) {
  const id = data.inspection.id;
  const [form, setForm] = useState({ action_required: '', responsible_party: '', due_date: '', finding_id: '' });

  const add = () =>
    run(async () => {
      await apiFetch(`/api/inspections/${id}/actions`, {
        method: 'POST',
        body: JSON.stringify({
          action_required: form.action_required.trim(),
          responsible_party: form.responsible_party.trim() || null,
          due_date: form.due_date || null,
          finding_id: form.finding_id ? Number(form.finding_id) : null,
        }),
      });
      setForm({ action_required: '', responsible_party: '', due_date: '', finding_id: '' });
    }, 'Corrective action added');

  return (
    <div className="flex flex-col gap-3">
      {data.corrective_actions.length === 0 ? (
        <EmptyState
          icon={<ClipboardList size={40} className="opacity-40" />}
          title="No corrective actions"
          description="Track what the locator must fix and by when."
        />
      ) : (
        data.corrective_actions.map((a) => {
          const overdue = isOverdue(a);
          return (
            <div key={a.id} className="rounded-xl border p-2.5" style={{ borderColor: 'var(--border)' }}>
              <div className="flex items-center justify-between gap-2">
                <Badge label={overdue ? 'OVERDUE' : a.status} styles={actionBadge(overdue ? 'OVERDUE' : a.status)} />
                <div className="flex items-center gap-1.5">
                  {perms.canEdit && a.status !== 'DONE' ? (
                    <>
                      <button
                        className="rounded-lg px-2 py-0.5 text-[11px] border disabled:opacity-40"
                        style={{ borderColor: 'var(--border)' }}
                        disabled={busy}
                        onClick={() =>
                          run(
                            () =>
                              apiFetch(`/api/inspections/actions/${a.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ status: 'IN_PROGRESS' }),
                              }),
                            'Marked in progress'
                          )
                        }
                      >
                        In progress
                      </button>
                      <button
                        className="rounded-lg px-2 py-0.5 text-[11px] border disabled:opacity-40"
                        style={{ borderColor: 'var(--border)' }}
                        disabled={busy}
                        onClick={() =>
                          run(
                            () =>
                              apiFetch(`/api/inspections/actions/${a.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ status: 'DONE' }),
                              }),
                            'Marked done'
                          )
                        }
                      >
                        Done
                      </button>
                    </>
                  ) : null}
                  {perms.canDelete ? (
                    <button
                      className="text-secondary hover:text-red-500 disabled:opacity-40"
                      disabled={busy}
                      onClick={() =>
                        run(() => apiFetch(`/api/inspections/actions/${a.id}`, { method: 'DELETE' }), 'Action removed')
                      }
                    >
                      <Trash2 size={13} />
                    </button>
                  ) : null}
                </div>
              </div>
              <div className="text-[13px] mt-1">{a.action_required}</div>
              <div className="text-[11px] text-secondary mt-1 flex flex-wrap gap-x-3">
                {a.responsible_party ? <span>Responsible: {a.responsible_party}</span> : null}
                <span style={{ color: overdue ? '#ef4444' : undefined }}>Due: {fmtDate(a.due_date)}</span>
                {a.completed_date ? <span>Completed: {fmtDate(a.completed_date)}</span> : null}
                {a.finding_description ? <span>Finding: {a.finding_description.slice(0, 60)}</span> : null}
              </div>
            </div>
          );
        })
      )}

      {perms.canAdd ? (
        <div className="rounded-xl border p-3 flex flex-col gap-2" style={{ borderColor: 'var(--border)' }}>
          <div className="text-[11px] font-bold uppercase tracking-wide text-secondary">Add corrective action</div>
          <Field label="Action required">
            <textarea
              className={cn(inputCls, 'min-h-[56px] resize-y')}
              value={form.action_required}
              onChange={(e) => setForm((f) => ({ ...f, action_required: e.target.value }))}
            />
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Responsible party">
              <input
                className={inputCls}
                value={form.responsible_party}
                onChange={(e) => setForm((f) => ({ ...f, responsible_party: e.target.value }))}
              />
            </Field>
            <Field label="Due date">
              <DatePicker
                mode="single"
                bordered
                fullWidth
                placeholder="Select date"
                value={parseYmd(form.due_date)}
                onChange={(d: Date | null) => setForm((f) => ({ ...f, due_date: toYmd(d) }))}
              />
            </Field>
          </div>
          {data.findings.length ? (
            <Field label="Link to finding (optional)">
              <AppSelect
                compact
                value={form.finding_id}
                onChange={(v) => setForm((f) => ({ ...f, finding_id: v }))}
                options={data.findings.map((f) => ({ value: String(f.id), label: f.description.slice(0, 60) }))}
              />
            </Field>
          ) : null}
          <div className="flex justify-end">
            <button
              className="rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
              style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
              disabled={busy || !form.action_required.trim()}
              onClick={add}
            >
              <Plus size={13} className="inline mr-1" /> Add
            </button>
          </div>
          <span className="hidden">{ACTION_STATUSES.join(',')}</span>
        </div>
      ) : null}
    </div>
  );
}

function ReportsTab({ data, perms, busy, run }: { data: DetailPayload; perms: Perms; busy: boolean; run: RunFn }) {
  const id = data.inspection.id;
  const [form, setForm] = useState({ doc_kind: 'REPORT', file_name: '', storage_path: '' });

  const add = () =>
    run(async () => {
      await apiFetch(`/api/inspections/${id}/documents`, {
        method: 'POST',
        body: JSON.stringify({
          doc_kind: form.doc_kind,
          file_name: form.file_name.trim(),
          storage_path: form.storage_path.trim(),
        }),
      });
      setForm({ doc_kind: 'REPORT', file_name: '', storage_path: '' });
    }, 'Document recorded');

  return (
    <div className="flex flex-col gap-3">
      <div className="text-[11px] text-secondary">
        File references (path or link) — this system stores document metadata, not the binary.
      </div>
      {data.documents.length === 0 ? (
        <EmptyState
          icon={<FileText size={40} className="opacity-40" />}
          title="No documents"
          description="Attach inspection report and supporting document references."
        />
      ) : (
        <div className="rounded-xl border divide-y" style={{ borderColor: 'var(--border)' }}>
          {data.documents.map((d) => (
            <div key={d.id} className="p-2.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="text-[13px] font-medium truncate">
                  {d.doc_kind === 'REPORT' ? '📄 ' : '📎 '}
                  {d.file_name}
                </div>
                <div className="text-[11px] text-secondary truncate">{d.storage_path}</div>
              </div>
              {perms.canDelete ? (
                <button
                  className="text-secondary hover:text-red-500 disabled:opacity-40 shrink-0"
                  disabled={busy}
                  onClick={() =>
                    run(() => apiFetch(`/api/inspections/documents/${d.id}`, { method: 'DELETE' }), 'Document removed')
                  }
                >
                  <Trash2 size={13} />
                </button>
              ) : null}
            </div>
          ))}
        </div>
      )}

      {perms.canAdd ? (
        <div className="rounded-xl border p-3 flex flex-col gap-2" style={{ borderColor: 'var(--border)' }}>
          <div className="text-[11px] font-bold uppercase tracking-wide text-secondary">Add document reference</div>
          <div className="grid grid-cols-2 gap-2">
            <Field label="Kind">
              <AppSelect
                compact
                isClearable={false}
                value={form.doc_kind}
                onChange={(v) => setForm((f) => ({ ...f, doc_kind: v }))}
                options={[
                  { value: 'REPORT', label: 'Inspection Report' },
                  { value: 'SUPPORTING', label: 'Supporting Document' },
                ]}
              />
            </Field>
            <Field label="File name">
              <input
                className={inputCls}
                value={form.file_name}
                onChange={(e) => setForm((f) => ({ ...f, file_name: e.target.value }))}
              />
            </Field>
          </div>
          <Field label="Path / link">
            <input
              className={inputCls}
              value={form.storage_path}
              onChange={(e) => setForm((f) => ({ ...f, storage_path: e.target.value }))}
              placeholder="\\server\share\report.pdf or https://…"
            />
          </Field>
          <div className="flex justify-end">
            <button
              className="rounded-lg px-3 py-1.5 text-[12px] font-semibold disabled:opacity-50"
              style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
              disabled={busy || !form.file_name.trim() || !form.storage_path.trim()}
              onClick={add}
            >
              <Plus size={13} className="inline mr-1" /> Add
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ActivityTab({ data }: { data: DetailPayload }) {
  if (data.activity.length === 0) {
    return (
      <EmptyState
        icon={<CalendarClock size={40} className="opacity-40" />}
        title="No activity"
        description="Inspection actions are logged here."
      />
    );
  }
  return (
    <ol className="flex flex-col gap-2">
      {data.activity.map((act) => (
        <li key={act.id} className="rounded-lg border px-3 py-2 text-[12px]" style={{ borderColor: 'var(--border)' }}>
          <div className="flex justify-between">
            <span className="font-semibold">{act.action.replace(/_/g, ' ')}</span>
            <span className="text-secondary">{fmtDate(act.created_at)}</span>
          </div>
          {act.detail ? <div className="text-secondary mt-0.5">{act.detail}</div> : null}
          <div className="text-[10px] text-secondary mt-0.5">{act.actor_name || act.actor_username || 'System'}</div>
        </li>
      ))}
    </ol>
  );
}

function NewInspection({
  meta,
  defaultProponentId,
  usedTypeCodes,
  onClose,
  onCreated,
}: {
  meta: Meta;
  defaultProponentId?: number;
  usedTypeCodes?: string[];
  onClose: () => void;
  onCreated: (id: number) => void;
}) {
  const [form, setForm] = useState({
    proponent_id: defaultProponentId ? String(defaultProponentId) : '',
    inspection_type_code: '',
    title: '',
    scheduled_date: '',
    assigned_inspector_id: '',
    validity_from: '',
    validity_to: '',
  });
  const [busy, setBusy] = useState(false);
  const availableTypes = useMemo(() => {
    const used = new Set(usedTypeCodes || []);
    return meta.types.filter((t) => !used.has(t.code));
  }, [meta.types, usedTypeCodes]);

  const submit = async () => {
    setBusy(true);
    try {
      const json = await apiFetch('/api/inspections', {
        method: 'POST',
        body: JSON.stringify({
          proponent_id: Number(form.proponent_id),
          inspection_type_code: form.inspection_type_code || null,
          title: form.title.trim(),
          scheduled_date: form.scheduled_date || null,
          validity_from: form.validity_from || null,
          validity_to: form.validity_to || null,
          assigned_inspector_id: form.assigned_inspector_id ? Number(form.assigned_inspector_id) : null,
        }),
      });
      toast.success('Inspection scheduled');
      onCreated(json.data.inspection.id);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[55] flex items-center justify-center px-3">
      <motion.div
        className="absolute inset-0"
        style={{ backgroundColor: 'rgba(0,0,0,.45)' }}
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        onClick={onClose}
      />
      <motion.div
        className="relative z-10 w-full max-w-md rounded-2xl border shadow-2xl p-4 flex flex-col gap-3"
        style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border)' }}
        initial={{ opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.96 }}
      >
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <div className="text-sm font-bold">New Inspection</div>
            {defaultProponentId ? (
              <div className="text-[11px] text-secondary truncate">
                {meta.proponents.find((p) => Number(p.id) === defaultProponentId)?.business_name || '—'}
              </div>
            ) : null}
          </div>
          <button className="text-[var(--text-muted)]" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        {/* Opened from a locator's drawer: the locator is already known. */}
        {defaultProponentId ? null : (
          <Field label="Locator">
            <AppSelect
              compact
              placeholder="Select locator…"
              value={form.proponent_id}
              onChange={(v) => setForm((f) => ({ ...f, proponent_id: v }))}
              options={meta.proponents.map((p) => ({ value: String(p.id), label: p.business_name }))}
            />
          </Field>
        )}
        <Field label="Requirement to inspect">
          <AppSelect
            compact
            placeholder="Select requirement…"
            value={form.inspection_type_code}
            onChange={(v) => setForm((f) => ({ ...f, inspection_type_code: v }))}
            options={availableTypes.map((t) => ({
              value: t.code,
              label: `${CHECKLIST_GROUP_LABEL[t.category] || t.category} · ${t.name}`,
            }))}
          />
          {availableTypes.length === 0 ? (
            <p className="mt-1 text-[11px] text-secondary">Every requirement already has an inspection here.</p>
          ) : null}
        </Field>
        <Field label="Title">
          <input
            className={inputCls}
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            placeholder="e.g. Annual Safety Inspection 2026"
          />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Scheduled date">
            <DatePicker
              mode="single"
              bordered
              fullWidth
              placeholder="Select date"
              value={parseYmd(form.scheduled_date)}
              onChange={(d: Date | null) => setForm((f) => ({ ...f, scheduled_date: toYmd(d) }))}
            />
          </Field>
          <Field label="Inspector (optional)">
            <AppSelect
              compact
              value={form.assigned_inspector_id}
              onChange={(v) => setForm((f) => ({ ...f, assigned_inspector_id: v }))}
              options={meta.inspectors.map((e) => ({ value: String(e.id), label: e.full_name || e.username }))}
            />
          </Field>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Validity from (optional)">
            <DatePicker
              mode="single"
              bordered
              fullWidth
              placeholder="Start date"
              value={parseYmd(form.validity_from)}
              onChange={(d: Date | null) => setForm((f) => ({ ...f, validity_from: toYmd(d) }))}
            />
          </Field>
          <Field label="Validity to (optional)">
            <DatePicker
              mode="single"
              bordered
              fullWidth
              placeholder="End date"
              value={parseYmd(form.validity_to)}
              onChange={(d: Date | null) => setForm((f) => ({ ...f, validity_to: toYmd(d) }))}
            />
          </Field>
        </div>
        {form.validity_from && form.validity_to && form.validity_to < form.validity_from ? (
          <p className="-mt-1 text-[11px]" style={{ color: '#ef4444' }}>
            The validity end date can't be before its start date.
          </p>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <button
            className="rounded-lg px-3 py-2 text-sm font-semibold border"
            style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
          <button
            className="rounded-lg px-3 py-2 text-sm font-semibold disabled:opacity-50"
            style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
            disabled={busy || !form.proponent_id || !form.title.trim()}
            onClick={submit}
          >
            {busy ? 'Saving…' : 'Schedule'}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
