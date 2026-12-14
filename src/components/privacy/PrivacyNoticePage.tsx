import React, { useEffect, useLayoutEffect, useState } from 'react';
import { ArrowLeft, FileSearch, Landmark, Loader2 } from 'lucide-react';
import { useSiteSettings } from '../../lib/siteSettings';
import { fetchPublicPrivacyNotice, type FooterColumn, type PrivacyNoticeContent } from '../../lib/privacyNotice';
import { PN, PrivacyNoticeBody } from './PrivacyNoticeBody';

// Public Privacy Notice page (/privacy). Opens with or without a session —
// the login page's consent notice and footer link here. Content comes from
// Portal Settings → Privacy Notice (GET /api/privacy-notice). Always light,
// laid out as CIAC's own page: navy header band with the logo and Philippine
// Standard Time, a plain white page, the DPO box, a grey footer.

function usePhilippineTime() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);
  // "Monday, December 14, 2026, 4:21:42 PM" — as on CIAC's site.
  const date = now.toLocaleDateString('en-US', { timeZone: 'Asia/Manila', weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const time = now.toLocaleTimeString('en-US', { timeZone: 'Asia/Manila', hour: 'numeric', minute: '2-digit', second: '2-digit' });
  return `${date}, ${time}`;
}

const FOOTER_TEXT = '#3d3d3d';
const FOOTER_LINK = '#2b3a80';

/** "Label | link" → a link (https:// in a new tab, or a portal path); anything
 * else is plain text. */
function FooterItem({ line }: { line: string }) {
  const bar = line.lastIndexOf('|');
  const label = (bar >= 0 ? line.slice(0, bar) : line).trim();
  const url = bar >= 0 ? line.slice(bar + 1).trim() : '';
  const external = /^https:\/\/\S+$/i.test(url);
  const internal = /^\/(?!\/)\S*$/.test(url);
  if (external || internal) {
    return (
      <a
        href={url}
        target={external ? '_blank' : undefined}
        rel={external ? 'noopener noreferrer' : undefined}
        className="hover:underline"
        style={{ color: FOOTER_LINK }}
      >
        {label}
      </a>
    );
  }
  return <span>{label}</span>;
}

function FooterColumnView({ column }: { column: FooterColumn }) {
  const lines = column.items.split('\n');
  return (
    <div>
      {column.title ? (
        <div className="mb-4 text-[12px] font-bold uppercase tracking-wide" style={{ color: FOOTER_TEXT }}>
          {column.title}
        </div>
      ) : null}
      {column.bulleted ? (
        <ul className="space-y-1 pl-5 text-[13px]" style={{ listStyleType: 'square', color: FOOTER_LINK }}>
          {lines
            .filter((l) => l.trim())
            .map((l, i) => (
              <li key={i}>
                <FooterItem line={l} />
              </li>
            ))}
        </ul>
      ) : (
        <div className="text-[13px] leading-relaxed" style={{ color: FOOTER_LINK }}>
          {lines.map((l, i) => (l.trim() ? <div key={i}><FooterItem line={l} /></div> : <div key={i} className="h-3" />))}
        </div>
      )}
    </div>
  );
}

const GOV_LINKS: [string, string][] = [
  ['Office of the President', 'https://op-proper.gov.ph/'],
  ['Office of the Vice President', 'https://ovp.gov.ph/'],
  ['Senate of the Philippines', 'https://web.senate.gov.ph/'],
  ['House of Representatives', 'https://www.congress.gov.ph/'],
  ['Supreme Court', 'https://sc.judiciary.gov.ph/'],
  ['Court of Appeals', 'https://ca.judiciary.gov.ph/'],
  ['Sandiganbayan', 'https://sb.judiciary.gov.ph/'],
];

/** The grey footer, as on CIAC's site: logo + paragraph and the editable
 * columns on top; the standard GOV.PH footer below. */
function PrivacyFooter({ content }: { content: PrivacyNoticeContent | null }) {
  const site = useSiteSettings();
  const brand = site.branding;
  const logo = site.assets.login_logo;
  const logoSrc = logo.url || logo.builtin;
  const columns = content?.footer_columns ?? [];
  const year = new Date().getFullYear();
  const ext = { target: '_blank', rel: 'noopener noreferrer', className: 'hover:underline', style: { color: FOOTER_LINK } } as const;
  const head = 'mb-3 text-[12px] font-bold uppercase tracking-wide';
  const seal = (Icon: typeof Landmark) => (
    <span
      className="hidden sm:inline-flex h-20 w-20 shrink-0 items-center justify-center rounded-full border-2"
      style={{ borderColor: '#c9ccd6', color: '#9aa0b4' }}
    >
      <Icon size={34} strokeWidth={1.5} />
    </span>
  );

  return (
    <footer className="print:hidden" style={{ backgroundColor: PN.footer, color: FOOTER_TEXT }}>
      <div className="mx-auto max-w-[1180px] px-5 sm:px-8">
        {/* Top: logo + about, then the columns (Portal Settings → Privacy Notice → Footer). */}
        <div className={`grid gap-10 py-12 ${columns.length ? 'lg:grid-cols-[420px_1fr]' : ''}`}>
          <div>
            {logoSrc ? <img src={logoSrc} alt={brand.org_short_name} className="h-[72px] w-auto" /> : null}
            {content?.footer_about ? <p className="mt-6 text-[13px] leading-[1.6]">{content.footer_about}</p> : null}
          </div>
          {columns.length ? (
            <div className={`grid gap-10 sm:grid-cols-2 ${columns.length >= 3 ? 'lg:grid-cols-3' : ''}`}>
              {columns.map((c) => (
                <FooterColumnView key={c.id} column={c} />
              ))}
            </div>
          ) : null}
        </div>

        {/* Bottom: the standard government footer. */}
        <div className="grid gap-10 border-t py-12 md:grid-cols-[1.3fr_1fr_0.8fr]" style={{ borderColor: '#dcdcdc' }}>
          <div className="space-y-10">
            <div className="flex gap-6">
              {seal(Landmark)}
              <div className="text-[13px]">
                <div className={head}>Republic of the Philippines</div>
                <p>All content is in the public domain unless otherwise stated.</p>
              </div>
            </div>
            <div className="flex gap-6">
              {seal(FileSearch)}
              <div className="text-[13px]">
                <div className={head}>Freedom of Information</div>
                <p>
                  <a href="https://www.foi.gov.ph/" {...ext}>
                    Learn more about the Freedom of Information of {brand.org_name}.
                  </a>
                </p>
              </div>
            </div>
          </div>
          <div className="text-[13px]">
            <div className={head}>About GOVPH</div>
            <p>Learn more about the Philippine government, its structure, how government works and the people behind it.</p>
            <div className="mt-5 space-y-1">
              <div><a href="https://www.gov.ph/" {...ext}>GOV.PH</a></div>
              <div><a href="https://data.gov.ph/" {...ext}>Open Data Portal</a></div>
              <div><a href="https://www.officialgazette.gov.ph/" {...ext}>Official Gazette</a></div>
            </div>
          </div>
          <div className="text-[13px]">
            <div className={head}>Government Links</div>
            <div className="space-y-1">
              {GOV_LINKS.map(([label, href]) => (
                <div key={label}>
                  <a href={href} {...ext}>
                    {label}
                  </a>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
      <div className="border-t" style={{ borderColor: '#dcdcdc' }}>
        <div className="mx-auto max-w-[1180px] px-5 py-4 text-[12px] sm:px-8">
          © {year} {brand.org_name}. {brand.footer_text}
        </div>
      </div>
    </footer>
  );
}

/** The whole page for a given notice. `preview` (Portal Settings) leaves out
 * the back link and anything that touches the browser tab. */
export function PrivacyNoticeView({
  content,
  preview = false,
  signedIn = false,
  onBack,
}: {
  content: PrivacyNoticeContent | null;
  preview?: boolean;
  signedIn?: boolean;
  onBack?: () => void;
}) {
  const site = useSiteSettings();
  const brand = site.branding;
  const loginLogo = site.assets.login_logo;
  const logoSrc = loginLogo.url || loginLogo.builtin;
  const pst = usePhilippineTime();

  return (
    <div className="w-full bg-white" style={{ color: PN.text, colorScheme: 'light' }}>
      <header style={{ backgroundColor: PN.navy, color: '#fff' }}>
        <div className="mx-auto flex max-w-[1180px] items-center justify-between gap-6 px-5 py-5 sm:px-8 sm:py-6">
          <div className="flex min-w-0 items-center gap-4 sm:gap-6">
            {logoSrc ? (
              <img src={logoSrc} alt={brand.org_short_name} className="h-14 sm:h-[88px] w-auto shrink-0" style={{ filter: 'brightness(0) invert(1)' }} />
            ) : (
              <span className="text-2xl font-bold">{brand.org_short_name}</span>
            )}
            {/* The portal's name beside CIAC's logo (Branding → portal name, "BRIDGE+"). */}
            <span className="h-10 sm:h-14 w-px shrink-0 bg-white/40" />
            <div className="min-w-0">
              <div className="text-2xl sm:text-[34px] font-extrabold leading-none tracking-tight">{brand.portal_name}</div>
              <div className="mt-1.5 hidden md:block max-w-[340px] text-[11px] leading-snug opacity-80">{brand.portal_tagline}</div>
            </div>
          </div>
          <div className="hidden sm:block text-right text-[13px] font-medium leading-snug">
            <div>Philippine Standard Time:</div>
            <div>{pst}</div>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1180px] px-5 pb-20 pt-8 sm:px-8 sm:pt-12">
        {preview ? null : (
          <button
            type="button"
            onClick={onBack}
            className="mb-6 inline-flex items-center gap-1.5 text-[13px] font-semibold cursor-pointer hover:underline print:hidden"
            style={{ color: PN.headingNavy }}
          >
            <ArrowLeft size={14} /> {signedIn ? 'Back to the portal' : 'Back to sign in'}
          </button>
        )}
        {content ? (
          <PrivacyNoticeBody content={content} />
        ) : (
          <div className="py-24 flex justify-center">
            <Loader2 className="h-7 w-7 animate-spin" style={{ color: PN.muted }} />
          </div>
        )}
      </main>

      <PrivacyFooter content={content} />
    </div>
  );
}

export function PrivacyNoticePage({ signedIn, onBack }: { signedIn: boolean; onBack: () => void }) {
  const site = useSiteSettings();
  const [content, setContent] = useState<PrivacyNoticeContent | null>(null);
  const [failed, setFailed] = useState(false);

  // Always light: drop the portal's dark mode while this page is open and
  // put it back on the way out.
  useLayoutEffect(() => {
    const root = document.documentElement;
    const wasDark = root.classList.contains('dark');
    root.classList.remove('dark');
    return () => {
      if (wasDark) root.classList.add('dark');
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetchPublicPrivacyNotice()
      .then((data) => {
        if (!cancelled) setContent(data.content);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!content) return;
    const previous = document.title;
    document.title = `${content.title || 'Privacy Notice'} · ${site.branding.tab_title}`;
    // Opened from a section link (/privacy#rights): scroll there once rendered.
    const hash = decodeURIComponent(window.location.hash.slice(1));
    if (hash) document.getElementById(`pn-${hash}`)?.scrollIntoView();
    return () => {
      document.title = previous;
    };
  }, [content, site.branding.tab_title]);

  if (failed) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white px-6 text-center text-sm" style={{ color: PN.muted }}>
        The privacy notice couldn't be loaded. Check your connection and reload the page.
      </div>
    );
  }
  return (
    <div className="min-h-screen bg-white">
      <PrivacyNoticeView content={content} signedIn={signedIn} onBack={onBack} />
    </div>
  );
}
