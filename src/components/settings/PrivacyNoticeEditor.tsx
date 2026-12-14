import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Info, ArrowDown, ArrowUp, Copy, ExternalLink, Eye, Loader2, Pencil, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Skeleton } from '../ui/Skeleton';
import { EmptyState } from '../ui/EmptyState';
import { ConfirmModal } from '../ui/ConfirmModal';
import { PrivacyNoticeView } from '../privacy/PrivacyNoticePage';
import { formatWhen, GroupHeader, Toggle } from './portalControls';
import {
  newSectionId,
  type PrivacyNoticeAdmin,
  type PrivacyNoticeContent,
  type PrivacyNoticeLimits,
  type PrivacySection,
  type FooterColumn,
} from '../../lib/privacyNotice';
import { loadSiteSettings } from '../../lib/siteSettings';

// Portal Settings → Privacy Notice: the editor for the public /privacy page.
// Works like the other Portal Settings tabs (e.g. Security → Cookie notice):
// every field shows "Default" until saved, an amber dot when changed, its
// help text, and Undo / Reset to default; the sticky bar counts unsaved
// changes with Discard / Save. On top of that, sections can be added,
// duplicated, moved and deleted. Saved as one document
// (PUT /api/privacy-notice, server/models/PrivacyNotice.js), audit-logged as
// SITE_PRIVACY_NOTICE_UPDATED.

type ScalarKey = 'title' | 'subtitle' | 'effective_date' | 'intro' | 'contact_title' | 'contact_details' | 'footer_about';
type SectionKey = 'heading' | 'subheading' | 'body';

type ScalarField = { key: ScalarKey; label: string; help: string; required?: boolean; multiline?: boolean; rows?: number; placeholder?: string };

// The page is edited in the order it reads: header (title block), body, footer.
const HEADER_FIELDS: ScalarField[] = [
  { key: 'title', label: 'Page title', help: 'The big heading at the top of the page, under the navy logo bar. Also the browser tab name.', required: true },
  {
    key: 'effective_date',
    label: 'Effective date',
    help: 'Any text, e.g. "January 1, 2027". Shown as "Effective …" under the title. Leave empty to hide.',
    placeholder: 'Not shown',
  },
  { key: 'subtitle', label: 'Subtitle', help: 'One line under the title. Leave empty to hide.', placeholder: 'Not shown' },
];
const INTRO_FIELD: ScalarField = {
  key: 'intro',
  label: 'Introduction',
  help: 'The opening paragraph at the top of the body, before the sections.',
  multiline: true,
  rows: 4,
};
const FOOTER_FIELDS: ScalarField[] = [
  {
    key: 'contact_title',
    label: 'Contact card title',
    help: 'Bold line on the contact card at the end of the notice, e.g. "The Data Privacy Officer". Leave both empty to hide the card.',
    placeholder: 'Not shown',
  },
  {
    key: 'contact_details',
    label: 'Contact details',
    help: 'One item per line: office, address, phone, email. Phone numbers and emails become clickable.',
    multiline: true,
    rows: 6,
  },
];
const FOOTER_ABOUT_FIELD: ScalarField = {
  key: 'footer_about',
  label: 'About text',
  help: 'The paragraph under the logo in the grey footer. Leave empty to hide.',
  multiline: true,
  rows: 4,
};
const SCALAR_FIELDS: ScalarField[] = [...HEADER_FIELDS, INTRO_FIELD, ...FOOTER_FIELDS, FOOTER_ABOUT_FIELD];

const ITEMS_HELP =
  'One item per line. Add a link with "Label | link" — a full https:// address, or a portal page such as /privacy. A line without a link shows as plain text; an empty line adds space.';

/** Same rule as the server: a link must be https:// or a portal path. */
function badItemLink(items: string): string | null {
  for (const line of items.split('\n')) {
    const bar = line.lastIndexOf('|');
    if (bar < 0) continue;
    const url = line.slice(bar + 1).trim();
    if (url && !/^https:\/\/\S+$/i.test(url) && !/^\/(?!\/)\S*$/.test(url)) return url;
  }
  return null;
}

const BODY_HELP = 'A blank line starts a new paragraph; start a line with "- " for a bullet. Links (https://…) and emails become clickable.';

const btn =
  'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold border cursor-pointer hover:bg-[var(--hover-bg)] disabled:opacity-40 disabled:cursor-not-allowed';
const iconBtn =
  'inline-flex h-8 w-8 items-center justify-center rounded-lg border cursor-pointer hover:bg-[var(--hover-bg)] disabled:opacity-40 disabled:cursor-not-allowed';

function DefaultBadge() {
  return (
    <span
      className="rounded-full px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide"
      style={{ backgroundColor: 'var(--control-bg)', color: 'var(--text-muted)' }}
      title="Not saved here yet — the built-in notice applies"
    >
      Default
    </span>
  );
}

function ChangedDot() {
  return <span aria-label="Changed" title="Changed, not saved yet" className="h-1.5 w-1.5 rounded-full bg-amber-400" />;
}

/** One field, laid out like Portal Settings' FieldRow: label, control, error,
 * help text and an Undo / Reset to default link. */
function PnField({
  id,
  label,
  required,
  help,
  value,
  saved,
  fallback,
  showDefaultBadge,
  multiline,
  rows = 4,
  max,
  placeholder,
  error,
  onChange,
}: {
  id: string;
  label: string;
  required?: boolean;
  help: string;
  value: string;
  /** The saved value (Undo goes back to it). */
  saved: string;
  /** The built-in value (Reset to default), when there is one. */
  fallback?: string;
  showDefaultBadge?: boolean;
  multiline?: boolean;
  rows?: number;
  max: number;
  placeholder?: string;
  error?: string | null;
  onChange: (v: string) => void;
}) {
  const changed = value !== saved;
  const resetAction: 'undo' | 'reset' | null = changed ? 'undo' : fallback !== undefined && value !== fallback ? 'reset' : null;
  const near = value.length >= max * 0.8;
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <label htmlFor={id} className="text-[11px] font-semibold" style={{ color: 'var(--text)' }}>
          {label}
          {required ? <span className="text-secondary"> *</span> : null}
        </label>
        {showDefaultBadge ? <DefaultBadge /> : null}
        {changed ? <ChangedDot /> : null}
      </div>
      <div>
        {multiline ? (
          <textarea
            id={id}
            rows={rows}
            className="app-input"
            style={{ height: 'auto', resize: 'vertical' }}
            maxLength={max}
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        ) : (
          <input
            id={id}
            type="text"
            autoComplete="off"
            className="app-input"
            maxLength={max}
            placeholder={placeholder}
            value={value}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
      </div>
      {error ? (
        <p role="alert" className="flex items-start gap-1.5 text-[10px] font-medium leading-snug" style={{ color: '#ef4444' }}>
          <AlertTriangle size={11} className="mt-px shrink-0" />
          <span>{error}</span>
        </p>
      ) : null}
      <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-0.5">
        <p className="text-[10px] text-secondary min-w-0">
          {help}
          {near ? ` ${value.length.toLocaleString()} / ${max.toLocaleString()} characters.` : ''}
        </p>
        {resetAction ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 text-[10px] font-semibold text-secondary hover:text-[var(--text)] cursor-pointer shrink-0"
            onClick={() => onChange(resetAction === 'undo' ? saved : (fallback as string))}
          >
            <RotateCcw size={10} />
            {resetAction === 'undo' ? 'Undo' : 'Reset to default'}
          </button>
        ) : null}
      </div>
    </div>
  );
}

/** "1 · Header" style heading for the three parts of the page. */
function PartHeader({ n, title, hint }: { n: number; title: string; hint: string }) {
  return (
    <div className="mb-4 flex items-start gap-3">
      <span
        className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[12px] font-bold"
        style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
      >
        {n}
      </span>
      <div className="min-w-0">
        <div className="text-[14px] font-bold" style={{ color: 'var(--text)' }}>
          {title}
        </div>
        <div className="text-[12px] text-secondary">{hint}</div>
      </div>
    </div>
  );
}

/** A small picture of the page showing where each part goes; click a part to jump to its fields. */
function PageMap() {
  const jump = (id: string) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const part = (id: string, n: number, title: string, what: string, style: React.CSSProperties, height: string) => (
    <button
      type="button"
      onClick={() => jump(id)}
      className={`flex w-full items-center gap-2 px-3 text-left cursor-pointer transition-opacity hover:opacity-85 ${height}`}
      style={style}
    >
      <span className="text-[11px] font-bold">
        {n} · {title}
      </span>
      <span className="truncate text-[10px] opacity-75">{what}</span>
    </button>
  );
  return (
    <div className="grid gap-4 sm:grid-cols-[220px_1fr] items-center rounded-xl border p-3" style={{ borderColor: 'var(--border-subtle)' }}>
      <div className="overflow-hidden rounded-lg border" style={{ borderColor: 'var(--border-subtle)' }}>
        {part('pn-part-header', 1, 'Header', 'Title, date', { backgroundColor: '#25276f', color: '#fff' }, 'h-10')}
        {part('pn-part-body', 2, 'Body', 'Intro + sections', { backgroundColor: '#ffffff', color: '#25276f' }, 'h-20')}
        {part('pn-part-footer', 3, 'Footer', 'Contact card, columns', { backgroundColor: '#eceef4', color: '#334155' }, 'h-9')}
      </div>
      <div className="text-[12px] text-secondary space-y-1">
        <div className="text-[10px] font-semibold uppercase tracking-widest">How the page is laid out</div>
        <p>
          The fields below follow the page from top to bottom: <strong>1 Header</strong>, <strong>2 Body</strong>, <strong>3 Footer</strong>.
          Click a part on the left to jump to its fields, or use <strong>Preview</strong> to see the result before saving.
        </p>
      </div>
    </div>
  );
}

/** Number of unsaved changes, counted like the other tabs (one per field),
 * plus one per added or removed section and one for a new order. */
function countChanges(saved: PrivacyNoticeContent, draft: PrivacyNoticeContent): number {
  let n = 0;
  for (const f of SCALAR_FIELDS) if (saved[f.key] !== draft[f.key]) n += 1;
  const before = new Map(saved.sections.map((s) => [s.id, s]));
  const after = new Set(draft.sections.map((s) => s.id));
  for (const s of draft.sections) {
    const old = before.get(s.id);
    if (!old) n += 1;
    else (['heading', 'subheading', 'body'] as SectionKey[]).forEach((k) => (n += old[k] !== s[k] ? 1 : 0));
  }
  for (const s of saved.sections) if (!after.has(s.id)) n += 1;
  const keptBefore = saved.sections.filter((s) => after.has(s.id)).map((s) => s.id).join('|');
  const keptAfter = draft.sections.filter((s) => before.has(s.id)).map((s) => s.id).join('|');
  if (keptBefore !== keptAfter) n += 1;
  // Footer columns, counted the same way.
  const savedCols = new Map((saved.footer_columns || []).map((c) => [c.id, c]));
  const draftColIds = new Set((draft.footer_columns || []).map((c) => c.id));
  for (const c of draft.footer_columns || []) {
    const old = savedCols.get(c.id);
    if (!old) n += 1;
    else n += Number(old.title !== c.title) + Number(old.items !== c.items) + Number(old.bulleted !== c.bulleted);
  }
  for (const c of saved.footer_columns || []) if (!draftColIds.has(c.id)) n += 1;
  const colsBefore = (saved.footer_columns || []).filter((c) => draftColIds.has(c.id)).map((c) => c.id).join('|');
  const colsAfter = (draft.footer_columns || []).filter((c) => savedCols.has(c.id)).map((c) => c.id).join('|');
  if (colsBefore !== colsAfter) n += 1;
  return n;
}

export function PrivacyNoticeEditor({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const [data, setData] = useState<PrivacyNoticeAdmin | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [draft, setDraft] = useState<PrivacyNoticeContent | null>(null);
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [reconsent, setReconsent] = useState(false);
  const [saving, setSaving] = useState(false);
  const [removeId, setRemoveId] = useState<string | null>(null);
  const [removeColumnId, setRemoveColumnId] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const [conflict, setConflict] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    try {
      const res = await fetch('/api/privacy-notice/admin', { credentials: 'include' });
      const json = await res.json().catch(() => ({}) as any);
      if (!res.ok || !json?.success) throw new Error(json?.message || 'Load failed');
      setData(json.data);
      setDraft(json.data.content);
      setConflict(null);
      setReconsent(false);
    } catch {
      setLoadFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const changeCount = useMemo(() => (data && draft ? countChanges(data.content, draft) : 0), [data, draft]);
  const dirty = changeCount > 0 || reconsent;

  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);

  // Closing the browser tab with unsaved edits asks first.
  useEffect(() => {
    if (!changeCount) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [changeCount]);

  const limits: PrivacyNoticeLimits | null = data?.limits ?? null;

  // Field errors, keyed like "title" or "<sectionId>.heading" — same rules as the server.
  const errors = useMemo(() => {
    const e: Record<string, string> = {};
    if (!draft || !limits) return e;
    if (!draft.title.trim()) e.title = 'Enter a page title.';
    draft.sections.forEach((s) => {
      if (!s.heading.trim()) e[`${s.id}.heading`] = 'Enter a heading, or delete this section.';
    });
    if (draft.sections.length > limits.sections) e.sections = `A notice can have at most ${limits.sections} sections.`;
    (draft.footer_columns || []).forEach((c) => {
      const bad = badItemLink(c.items);
      if (bad) e[`${c.id}.items`] = `"${bad}" isn't allowed — use a full https:// link or a portal page such as /privacy.`;
    });
    return e;
  }, [draft, limits]);
  const hasErrors = Object.keys(errors).length > 0;

  const setHeader = (key: ScalarKey, value: string) => setDraft((d) => (d ? { ...d, [key]: value } : d));
  const setSection = (id: string, patch: Partial<PrivacySection>) =>
    setDraft((d) => (d ? { ...d, sections: d.sections.map((s) => (s.id === id ? { ...s, ...patch } : s)) } : d));

  const addSection = (afterIndex?: number, copyOf?: PrivacySection) => {
    const section: PrivacySection = copyOf
      ? { ...copyOf, id: newSectionId(), heading: `${copyOf.heading} (copy)` }
      : { id: newSectionId(), heading: '', subheading: '', body: '' };
    setDraft((d) => {
      if (!d) return d;
      const list = [...d.sections];
      list.splice(afterIndex == null ? list.length : afterIndex + 1, 0, section);
      return { ...d, sections: list };
    });
    window.setTimeout(() => {
      const el = document.getElementById(`pn-${section.id}-heading`);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el?.focus({ preventScroll: true });
    }, 50);
  };

  const moveSection = (index: number, delta: number) =>
    setDraft((d) => {
      if (!d) return d;
      const to = index + delta;
      if (to < 0 || to >= d.sections.length) return d;
      const list = [...d.sections];
      const [item] = list.splice(index, 1);
      list.splice(to, 0, item);
      return { ...d, sections: list };
    });

  const removeSection = (id: string) => setDraft((d) => (d ? { ...d, sections: d.sections.filter((s) => s.id !== id) } : d));

  const setColumn = (id: string, patch: Partial<FooterColumn>) =>
    setDraft((d) => (d ? { ...d, footer_columns: d.footer_columns.map((c) => (c.id === id ? { ...c, ...patch } : c)) } : d));
  const addColumn = () =>
    setDraft((d) =>
      d ? { ...d, footer_columns: [...(d.footer_columns || []), { id: newSectionId(), title: '', bulleted: true, items: '' }] } : d
    );
  const moveColumn = (index: number, delta: number) =>
    setDraft((d) => {
      if (!d) return d;
      const to = index + delta;
      if (to < 0 || to >= d.footer_columns.length) return d;
      const list = [...d.footer_columns];
      const [item] = list.splice(index, 1);
      list.splice(to, 0, item);
      return { ...d, footer_columns: list };
    });
  const removeColumn = (id: string) =>
    setDraft((d) => (d ? { ...d, footer_columns: d.footer_columns.filter((c) => c.id !== id) } : d));

  const save = async () => {
    if (!draft || !data || hasErrors) return;
    setSaving(true);
    try {
      const res = await fetch('/api/privacy-notice', {
        method: 'PUT',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: draft, updated_at: data.updated_at, require_reconsent: reconsent }),
      });
      const json = await res.json().catch(() => ({}) as any);
      if (res.status === 409) {
        setConflict(json?.message || 'Someone else saved the privacy notice while you were editing.');
        return;
      }
      if (!res.ok || !json?.success) throw new Error(json?.message || 'The privacy notice could not be saved.');
      setData(json.data);
      setDraft(json.data.content);
      toast.success(
        reconsent
          ? `Privacy notice saved. Everyone will be asked to agree again at their next sign-in.`
          : 'Privacy notice saved.'
      );
      setReconsent(false);
      void loadSiteSettings();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'The privacy notice could not be saved.');
    } finally {
      setSaving(false);
    }
  };

  const renderScalar = (f: ScalarField) =>
    data && draft && limits ? (
      <PnField
        key={f.key}
        id={`pn-${f.key}`}
        label={f.label}
        required={f.required}
        help={f.key === 'intro' ? `${f.help} ${BODY_HELP}` : f.help}
        value={draft[f.key] ?? ''}
        saved={data.content[f.key] ?? ''}
        fallback={data.default_content[f.key]}
        showDefaultBadge={data.is_default}
        multiline={f.multiline}
        rows={f.rows}
        max={limits[f.key]}
        placeholder={f.placeholder}
        error={errors[f.key]}
        onChange={(v) => setHeader(f.key, v)}
      />
    ) : null;

  if (loading && !data) {
    return (
      <div className="space-y-3 py-2">
        <Skeleton className="h-6 w-48 rounded-lg" />
        <Skeleton className="h-[260px] w-full rounded-xl" />
      </div>
    );
  }
  if (loadFailed || !data || !draft || !limits) {
    return <EmptyState title="Privacy notice unavailable" description="It couldn't be loaded. Check your connection and reload the page." />;
  }

  const savedById = new Map(data.content.sections.map((s) => [s.id, s]));
  const defaultById = new Map(data.default_content.sections.map((s) => [s.id, s]));
  const removing = draft.sections.find((s) => s.id === removeId);
  const atMax = draft.sections.length >= limits.sections;
  const btnStyle = { borderColor: 'var(--border-subtle)', color: 'var(--text)' };

  return (
    <div className="min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 mb-5">
        <div className="min-w-0">
          <div className="text-[10px] font-semibold text-secondary uppercase tracking-widest">Privacy Notice</div>
          <div className="text-[12px] text-secondary">
            {data.is_default
              ? 'Not changed from the defaults yet'
              : `Last changed by ${data.updated_by || 'an administrator'} · ${formatWhen(data.updated_at)}`}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="tablist"
            aria-label="Edit or preview"
            className="inline-flex rounded-lg border p-0.5"
            style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--control-bg)' }}
          >
            {(['edit', 'preview'] as const).map((m) => (
              <button
                key={m}
                type="button"
                role="tab"
                aria-selected={mode === m}
                onClick={() => setMode(m)}
                className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-semibold cursor-pointer"
                style={mode === m ? { backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' } : { color: 'var(--text)' }}
              >
                {m === 'edit' ? <Pencil size={13} /> : <Eye size={13} />}
                {m === 'edit' ? 'Edit' : 'Preview'}
              </button>
            ))}
          </div>
          <a href="/privacy" target="_blank" rel="noopener noreferrer" className={btn} style={btnStyle} title="Opens the saved page in a new tab">
            <ExternalLink size={13} /> Open page
          </a>
        </div>
      </div>

      {conflict ? (
        <div
          className="mb-4 rounded-xl border px-3 py-2.5 text-[12px] flex flex-col sm:flex-row sm:items-center justify-between gap-2"
          style={{ borderColor: 'rgba(245,158,11,.45)', backgroundColor: 'rgba(245,158,11,.10)', color: 'var(--text)' }}
        >
          <span>{conflict} Reloading discards your unsaved edits.</span>
          <button type="button" className="font-semibold underline cursor-pointer" onClick={() => void load()}>
            Reload
          </button>
        </div>
      ) : null}

      {mode === 'preview' ? (
        <div className="overflow-hidden rounded-xl border" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="px-3 py-2 text-[10px] font-semibold uppercase tracking-widest text-secondary" style={{ backgroundColor: 'var(--control-bg)' }}>
            Preview — exactly as visitors see it, unsaved changes included
          </div>
          <PrivacyNoticeView content={draft} preview />
        </div>
      ) : (
        <div className="space-y-8">
          <PageMap />

          {/* ---------------------------- 1 · Header ---------------------------- */}
          <section id="pn-part-header" className="scroll-mt-4">
            <PartHeader n={1} title="Header" hint="The top of the page: title, effective date and subtitle, right under the navy bar (the bar itself — logo and Philippine Standard Time — is fixed)." />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-4">
              {HEADER_FIELDS.map((f) => renderScalar(f))}
            </div>
          </section>

          {/* ----------------------------- 2 · Body ----------------------------- */}
          <section id="pn-part-body" className="scroll-mt-4 border-t pt-6" style={{ borderColor: 'var(--border-subtle)' }}>
            <PartHeader
              n={2}
              title="Body"
              hint="The main text: the introduction, then the sections in this order."
            />
            <div className="mb-5">{renderScalar(INTRO_FIELD)}</div>

            <div className="flex flex-wrap items-end justify-between gap-2">
              <GroupHeader title={`Sections (${draft.sections.length})`} hint="Heading, optional sub-heading and details. Use the arrows to reorder." />
              <button type="button" className={`${btn} mb-2`} style={btnStyle} disabled={atMax} onClick={() => addSection()}>
                <Plus size={14} /> Add section
              </button>
            </div>
            {errors.sections ? (
              <p role="alert" className="mb-2 text-[10px] font-medium" style={{ color: '#ef4444' }}>
                {errors.sections}
              </p>
            ) : null}

            {draft.sections.length === 0 ? (
              <div className="rounded-xl border border-dashed p-6 text-center text-[12px] text-secondary" style={{ borderColor: 'var(--border)' }}>
                No sections yet. Click Add section.
              </div>
            ) : null}

            <div className="space-y-3">
              {draft.sections.map((s, i) => {
                const saved = savedById.get(s.id);
                const builtIn = defaultById.get(s.id);
                const isNew = !saved;
                const sectionChanged = isNew || saved.heading !== s.heading || saved.subheading !== s.subheading || saved.body !== s.body;
                const savedOf = (k: SectionKey) => (saved ? saved[k] : '');
                const field = (k: SectionKey, label: string, help: string, extra: Partial<React.ComponentProps<typeof PnField>> = {}) => (
                  <PnField
                    id={`pn-${s.id}-${k}`}
                    label={label}
                    help={help}
                    value={s[k]}
                    saved={savedOf(k)}
                    fallback={builtIn ? builtIn[k] : undefined}
                    showDefaultBadge={data.is_default && Boolean(builtIn)}
                    max={limits[k]}
                    error={errors[`${s.id}.${k}`]}
                    onChange={(v) => setSection(s.id, { [k]: v })}
                    {...extra}
                  />
                );
                return (
                  <div key={s.id} className="rounded-xl border p-3 space-y-3" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="text-[12px] font-semibold" style={{ color: 'var(--text)' }}>
                          Section {i + 1}
                        </span>
                        {isNew ? (
                          <span
                            className="rounded-full px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide"
                            style={{ color: '#059669', backgroundColor: 'rgba(16,185,129,.14)' }}
                          >
                            New
                          </span>
                        ) : sectionChanged ? (
                          <ChangedDot />
                        ) : null}
                        <span className="truncate text-[11px] text-secondary">{s.heading ? `· ${s.heading}` : ''}</span>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button type="button" className={iconBtn} style={btnStyle} title="Move up" aria-label="Move up" disabled={i === 0} onClick={() => moveSection(i, -1)}>
                          <ArrowUp size={14} />
                        </button>
                        <button
                          type="button"
                          className={iconBtn}
                          style={btnStyle}
                          title="Move down"
                          aria-label="Move down"
                          disabled={i === draft.sections.length - 1}
                          onClick={() => moveSection(i, 1)}
                        >
                          <ArrowDown size={14} />
                        </button>
                        <button type="button" className={iconBtn} style={btnStyle} title="Duplicate" aria-label="Duplicate" disabled={atMax} onClick={() => addSection(i, s)}>
                          <Copy size={14} />
                        </button>
                        <button
                          type="button"
                          className={iconBtn}
                          style={{ borderColor: 'rgba(239,68,68,.45)', color: '#ef4444' }}
                          title="Delete section"
                          aria-label="Delete section"
                          onClick={() => {
                            // A blank section just added goes without asking.
                            if (!s.heading.trim() && !s.subheading.trim() && !s.body.trim()) removeSection(s.id);
                            else setRemoveId(s.id);
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-4">
                      {field('heading', 'Heading', 'The section title, numbered on the page.', { required: true, placeholder: 'e.g. Your rights' })}
                      {field('subheading', 'Sub-heading', 'Small line under the heading. Leave empty to hide.', { placeholder: 'Not shown' })}
                    </div>
                    {field('body', 'Details', BODY_HELP, { multiline: true, rows: 6 })}
                    <div className="flex justify-end">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1 text-[10px] font-semibold text-secondary hover:text-[var(--text)] cursor-pointer disabled:opacity-40"
                        disabled={atMax}
                        onClick={() => addSection(i)}
                      >
                        <Plus size={11} /> Insert a section below
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {draft.sections.length > 0 ? (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                <button type="button" className={btn} style={btnStyle} disabled={atMax} onClick={() => addSection()}>
                  <Plus size={14} /> Add section
                </button>
                <button
                  type="button"
                  className="inline-flex items-center gap-1 text-[10px] font-semibold text-secondary hover:text-[var(--text)] cursor-pointer"
                  onClick={() => setConfirmReset(true)}
                >
                  <RotateCcw size={10} /> Reset everything to the built-in notice
                </button>
              </div>
            ) : null}
          </section>

          {/* ---------------------------- 3 · Footer ---------------------------- */}
          <section id="pn-part-footer" className="scroll-mt-4 border-t pt-6" style={{ borderColor: 'var(--border-subtle)' }}>
            <PartHeader n={3} title="Footer" hint="The end of the page: the contact card for privacy questions, then the grey footer." />

            <GroupHeader title="Contact card" hint="The bordered box after the last section" />
            <div className="grid grid-cols-1 md:grid-cols-2 gap-x-4 gap-y-4">{FOOTER_FIELDS.map((f) => renderScalar(f))}</div>

            <div className="mt-6">
              <GroupHeader title="Grey footer" hint="Logo and about text on the left, then the columns from left to right" />
              {renderScalar(FOOTER_ABOUT_FIELD)}
            </div>

            <div className="mt-5 flex flex-wrap items-end justify-between gap-2">
              <GroupHeader title={`Footer columns (${(draft.footer_columns || []).length})`} hint="E.g. Business, Quick Links, the office address. Use the arrows to reorder." />
              <button
                type="button"
                className={`${btn} mb-2`}
                style={btnStyle}
                disabled={(draft.footer_columns || []).length >= limits.footer_columns}
                onClick={addColumn}
              >
                <Plus size={14} /> Add column
              </button>
            </div>
            <div className="grid gap-3 lg:grid-cols-2">
              {(draft.footer_columns || []).map((c, i) => {
                const saved = (data.content.footer_columns || []).find((x) => x.id === c.id);
                const builtIn = (data.default_content.footer_columns || []).find((x) => x.id === c.id);
                const changed = !saved || saved.title !== c.title || saved.items !== c.items || saved.bulleted !== c.bulleted;
                const count = (draft.footer_columns || []).length;
                return (
                  <div key={c.id} className="rounded-xl border p-3 space-y-3" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span className="text-[12px] font-semibold" style={{ color: 'var(--text)' }}>
                          Column {i + 1}
                        </span>
                        {!saved ? (
                          <span
                            className="rounded-full px-1.5 py-px text-[9px] font-semibold uppercase tracking-wide"
                            style={{ color: '#059669', backgroundColor: 'rgba(16,185,129,.14)' }}
                          >
                            New
                          </span>
                        ) : changed ? (
                          <ChangedDot />
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button type="button" className={iconBtn} style={btnStyle} title="Move left" aria-label="Move left" disabled={i === 0} onClick={() => moveColumn(i, -1)}>
                          <ArrowUp size={14} className="-rotate-90" />
                        </button>
                        <button
                          type="button"
                          className={iconBtn}
                          style={btnStyle}
                          title="Move right"
                          aria-label="Move right"
                          disabled={i === count - 1}
                          onClick={() => moveColumn(i, 1)}
                        >
                          <ArrowDown size={14} className="-rotate-90" />
                        </button>
                        <button
                          type="button"
                          className={iconBtn}
                          style={{ borderColor: 'rgba(239,68,68,.45)', color: '#ef4444' }}
                          title="Delete column"
                          aria-label="Delete column"
                          onClick={() => {
                            if (!c.title.trim() && !c.items.trim()) removeColumn(c.id);
                            else setRemoveColumnId(c.id);
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                    <PnField
                      id={`pn-col-${c.id}-title`}
                      label="Column title"
                      help="Shown in capitals above the items."
                      value={c.title}
                      saved={saved ? saved.title : ''}
                      fallback={builtIn?.title}
                      showDefaultBadge={data.is_default && Boolean(builtIn)}
                      max={limits.column_title}
                      placeholder="e.g. Quick Links"
                      onChange={(v) => setColumn(c.id, { title: v })}
                    />
                    <PnField
                      id={`pn-col-${c.id}-items`}
                      label="Items"
                      help={ITEMS_HELP}
                      value={c.items}
                      saved={saved ? saved.items : ''}
                      fallback={builtIn?.items}
                      showDefaultBadge={data.is_default && Boolean(builtIn)}
                      multiline
                      rows={7}
                      max={limits.column_items}
                      error={errors[`${c.id}.items`]}
                      onChange={(v) => setColumn(c.id, { items: v })}
                    />
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[11px] font-semibold" style={{ color: 'var(--text)' }}>
                          Bulleted list
                        </div>
                        <p className="text-[10px] text-secondary">On for link lists. Off for an address or phone numbers.</p>
                      </div>
                      <Toggle checked={c.bulleted} onChange={(v) => setColumn(c.id, { bulleted: v })} label="Bulleted list" />
                    </div>
                  </div>
                );
              })}
            </div>

            <p
              className="mt-4 flex items-start gap-2 rounded-lg border px-3 py-2 text-[11px] text-secondary"
              style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--control-bg)' }}
            >
              <Info size={13} className="mt-px shrink-0" />
              <span>
                Fixed parts: the government links row (Republic of the Philippines, Freedom of Information, About GOVPH, Government Links) and the
                copyright line, which uses the organization name and footer text from the <strong>Branding</strong> tab.
              </span>
            </p>
          </section>

          <section className="border-t pt-6" style={{ borderColor: 'var(--border-subtle)' }}>
            <GroupHeader title="Consent" hint="The notice shown before signing in links to this page" />
            <div className="flex items-start justify-between gap-3 py-1">
              <div className="min-w-0">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold" style={{ color: 'var(--text)' }}>
                  Ask everyone to agree again
                  {reconsent ? <ChangedDot /> : null}
                </div>
                <p className="text-[10px] text-secondary mt-0.5">
                  For significant changes. When saved, every user sees the cookie and privacy notice again at their next sign-in and must
                  click "I agree" (recorded in the Audit Log). Leave off for small fixes such as typos.
                </p>
              </div>
              <Toggle checked={reconsent} onChange={setReconsent} label="Ask everyone to agree again" />
            </div>
          </section>
        </div>
      )}

      {/* Sticky so Save stays reachable — same bar as the other tabs. */}
      <div
        className="sticky z-10 -mx-3 sm:-mx-5 mt-6 px-3 sm:px-5 py-3 border-t flex flex-col-reverse sm:flex-row sm:items-center sm:justify-between gap-2"
        style={{ borderColor: 'var(--border-subtle)', backgroundColor: 'var(--surface)', bottom: 0 }}
      >
        <span className="text-[11px] text-secondary">
          {hasErrors
            ? 'Fix the highlighted field before saving'
            : changeCount
              ? `${changeCount} unsaved ${changeCount === 1 ? 'change' : 'changes'}${reconsent ? ' · everyone will be asked to agree again' : ''}`
              : reconsent
                ? 'Save to ask everyone to agree again'
                : 'No unsaved changes'}
        </span>
        <div className="flex gap-2">
          <button
            type="button"
            disabled={!dirty || saving}
            onClick={() => {
              setDraft(data.content);
              setReconsent(false);
            }}
            className="flex-1 sm:flex-none rounded-lg px-3 py-2 text-sm font-semibold border cursor-pointer hover:bg-[var(--hover-bg)] disabled:opacity-50 disabled:cursor-not-allowed"
            style={btnStyle}
          >
            Discard
          </button>
          <button
            type="button"
            disabled={!dirty || saving || hasErrors}
            onClick={() => void save()}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 rounded-lg px-4 py-2 text-sm font-semibold cursor-pointer hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
            style={{ backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }}
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
            <span className="sm:hidden">Save</span>
            <span className="hidden sm:inline">Save privacy notice</span>
          </button>
        </div>
      </div>

      <ConfirmModal
        open={Boolean(removing)}
        title="Delete this section?"
        description={`"${removing?.heading || 'Untitled section'}" is removed from the page when you save. Discard brings it back until then.`}
        confirmText="Delete"
        danger
        onCancel={() => setRemoveId(null)}
        onConfirm={() => {
          if (removeId) removeSection(removeId);
          setRemoveId(null);
        }}
      />

      <ConfirmModal
        open={Boolean(removeColumnId)}
        title="Delete this footer column?"
        description={`"${draft.footer_columns.find((c) => c.id === removeColumnId)?.title || 'Untitled column'}" is removed from the footer when you save. Discard brings it back until then.`}
        confirmText="Delete"
        danger
        onCancel={() => setRemoveColumnId(null)}
        onConfirm={() => {
          if (removeColumnId) removeColumn(removeColumnId);
          setRemoveColumnId(null);
        }}
      />

      <ConfirmModal
        open={confirmReset}
        title="Reset everything to the built-in notice?"
        description="Every field and section is replaced with the built-in notice. Nothing changes for visitors until you save, and Discard undoes it."
        confirmText="Reset"
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => {
          setDraft(data.default_content);
          setConfirmReset(false);
        }}
      />
    </div>
  );
}
