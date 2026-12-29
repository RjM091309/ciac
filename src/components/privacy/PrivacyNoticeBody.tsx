import React from 'react';
import { ShieldCheck } from 'lucide-react';
import type { PrivacyNoticeContent, PrivacySection } from '../../lib/privacyNotice';

// The Privacy Notice's text, laid out like CIAC's own page
// (www.ciac.gov.ph/privacy-notice): dark bold title, justified paragraphs,
// navy monospace section headings, square bullets, and the DPO box at the
// end. Always light, whatever the portal's theme — used by the public
// /privacy page and the editor's preview.
//
// Plain text only: a blank line = new paragraph, lines starting with "- " or
// "• " = bullets, "1. " = a numbered list, single line breaks are kept, and
// https:// links and email addresses become clickable. Nothing the admin
// types is ever inserted as HTML.

export const PN = {
  navy: 'var(--brand-navy)',
  headingNavy: '#000080',
  title: '#333333',
  text: '#333333',
  muted: '#666666',
  border: '#dddddd',
  footer: '#eeeeee',
};

const HEADING_FONT = "'Courier New', Courier, 'Lucida Console', monospace";
const BODY_FONT = "Lato, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

const LINK_RE = /(https:\/\/[^\s<>()]+[^\s<>().,;:!?'"]|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g;

function linkify(text: string): React.ReactNode[] {
  const out: React.ReactNode[] = [];
  let last = 0;
  for (const m of text.matchAll(LINK_RE)) {
    const start = m.index ?? 0;
    if (start > last) out.push(text.slice(last, start));
    const value = m[0];
    const web = value.startsWith('https://');
    out.push(
      <a
        key={`${start}-${value}`}
        href={web ? value : `mailto:${value}`}
        target={web ? '_blank' : undefined}
        rel="noopener noreferrer"
        className="hover:underline"
        style={{ color: PN.headingNavy }}
      >
        {value}
      </a>
    );
    last = start + value.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const BULLET = /^\s*[-•*]\s+/;
const NUMBERED = /^\s*\d{1,3}[.)]\s+/;

function renderLines(lines: string[]) {
  return lines.map((l, j) => (
    <React.Fragment key={j}>
      {j > 0 ? <br /> : null}
      {linkify(l)}
    </React.Fragment>
  ));
}

export function RichText({ text, className = '', justify = false }: { text: string; className?: string; justify?: boolean }) {
  const blocks = String(text || '')
    .replace(/\r\n?/g, '\n')
    .split(/\n\s*\n/)
    .map((b) => b.replace(/^\n+|\n+$/g, ''))
    .filter((b) => b.trim());
  if (!blocks.length) return null;
  const pStyle: React.CSSProperties = justify ? { textAlign: 'justify' } : {};
  return (
    <div className={`space-y-5 ${className}`}>
      {blocks.map((block, i) => {
        const lines = block.split('\n').filter((l) => l.trim());
        // A block may open with a lead-in line, then continue as a list.
        const first = lines.findIndex((l) => BULLET.test(l) || NUMBERED.test(l));
        if (first >= 0) {
          const kind = BULLET.test(lines[first]) ? BULLET : NUMBERED;
          const rest = lines.slice(first);
          if (rest.every((l) => kind.test(l))) {
            const lead = lines.slice(0, first);
            const items = rest.map((l) => l.replace(kind, ''));
            const list =
              kind === BULLET ? (
                <ul className="pl-10 space-y-0.5" style={{ listStyleType: 'square' }}>
                  {items.map((t, j) => (
                    <li key={j}>{linkify(t)}</li>
                  ))}
                </ul>
              ) : (
                <ol className="pl-10 space-y-0.5" style={{ listStyleType: 'decimal' }}>
                  {items.map((t, j) => (
                    <li key={j}>{linkify(t)}</li>
                  ))}
                </ol>
              );
            return (
              <div key={i} className="space-y-5">
                {lead.length ? <p style={pStyle}>{renderLines(lead)}</p> : null}
                {list}
              </div>
            );
          }
        }
        return (
          <p key={i} style={pStyle}>
            {renderLines(lines)}
          </p>
        );
      })}
    </div>
  );
}

/** The DPO box at the end of the notice, like CIAC's: a bordered two-cell
 * box, seal on the left, the office's details on the right. */
export function ContactCard({ title, details }: { title: string; details: string }) {
  const lines = String(details || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!title.trim() && !lines.length) return null;
  return (
    <div className="mt-14 border sm:grid sm:grid-cols-[245px_1fr]" style={{ borderColor: PN.border }}>
      <div className="flex items-center justify-center border-b px-6 py-8 sm:border-b-0 sm:border-r" style={{ borderColor: PN.border }}>
        <div
          className="flex h-40 w-32 flex-col items-center justify-center gap-2 rounded-t-full rounded-b-[40px] border-[5px] text-center"
          style={{ borderColor: PN.navy, color: PN.navy }}
        >
          <ShieldCheck size={38} strokeWidth={1.8} />
          <span className="text-[13px] font-extrabold leading-tight tracking-tight">DATA
            <br />
            PRIVACY
          </span>
        </div>
      </div>
      <div className="space-y-3 px-5 py-5 text-[15px] font-semibold" style={{ color: PN.title }}>
        {title.trim() ? <div>{title}</div> : null}
        {lines.map((line, i) => (
          <div key={i}>
            {/^\S+@\S+\.\S+$/.test(line) ? (
              <a href={`mailto:${line}`} className="hover:underline">
                {line}
              </a>
            ) : /^\+?[\d\s()./-]{7,}$/.test(line) ? (
              <a href={`tel:${line.replace(/[^\d+]/g, '')}`} className="hover:underline">
                {line}
              </a>
            ) : (
              linkify(line)
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

export function visibleSections(content: PrivacyNoticeContent): PrivacySection[] {
  return content.sections.filter((s) => s.heading.trim());
}

/** Title, intro, sections and the DPO box. */
export function PrivacyNoticeBody({ content }: { content: PrivacyNoticeContent }) {
  const sections = visibleSections(content);
  return (
    <article className="text-[15px] leading-[1.6]" style={{ color: PN.text, fontFamily: BODY_FONT }}>
      <h1 className="text-[32px] font-extrabold" style={{ color: PN.title }}>
        {content.title || 'Privacy Notice'}
      </h1>
      {content.subtitle ? (
        <p className="mt-1 text-[16px]" style={{ color: PN.muted }}>
          {content.subtitle}
        </p>
      ) : null}
      {content.effective_date ? (
        <p className="mt-1 text-[13px] italic" style={{ color: PN.muted }}>
          Effective {content.effective_date}
        </p>
      ) : null}

      {content.intro ? <RichText text={content.intro} justify className="mt-7" /> : null}

      {sections.map((s) => (
        <section key={s.id} id={`pn-${s.id}`} className="scroll-mt-6">
          <h2
            className="mt-9 mb-5 text-[24px] font-bold leading-tight"
            style={{ color: PN.headingNavy, fontFamily: HEADING_FONT, letterSpacing: '-0.01em' }}
          >
            {s.heading}
          </h2>
          {s.subheading ? (
            <p className="-mt-3 mb-4 text-[13px] font-semibold uppercase tracking-wide" style={{ color: PN.muted }}>
              {s.subheading}
            </p>
          ) : null}
          <RichText text={s.body} justify />
        </section>
      ))}

      <ContactCard title={content.contact_title || ''} details={content.contact_details || ''} />
    </article>
  );
}
