// Privacy Notice content: shown on the public /privacy page and edited in
// Portal Settings → Privacy. The server (server/models/PrivacyNotice.js)
// validates and stores it; this is the shape both sides use.

export type PrivacySection = {
  id: string;
  heading: string;
  subheading: string;
  /** Plain text. A blank line starts a new paragraph; lines starting with
   * "- " (or "• ") form a bullet list, lines starting with "1. " a numbered
   * list. Links and emails become clickable. */
  body: string;
};

export type PrivacyNoticeContent = {
  title: string;
  subtitle: string;
  effective_date: string;
  intro: string;
  sections: PrivacySection[];
  /** The contact card at the end (e.g. "The Data Privacy Officer"). */
  contact_title: string;
  /** One item per line; phone numbers and emails become links. */
  contact_details: string;
  /** Grey footer: the paragraph under the logo. */
  footer_about: string;
  footer_columns: FooterColumn[];
};

/** A footer column. `items`: one per line, "Label | link" (https:// or a
 * portal path like /privacy); a line without a link is plain text, an empty
 * line adds space. */
export type FooterColumn = {
  id: string;
  title: string;
  bulleted: boolean;
  items: string;
};

export type PrivacyNoticeLimits = {
  title: number;
  subtitle: number;
  effective_date: number;
  intro: number;
  heading: number;
  subheading: number;
  body: number;
  sections: number;
  contact_title: number;
  contact_details: number;
  footer_about: number;
  footer_columns: number;
  column_title: number;
  column_items: number;
};

export type PrivacyNoticeAdmin = {
  content: PrivacyNoticeContent;
  version: number;
  updated_at: string | null;
  updated_by: string | null;
  is_default: boolean;
  limits: PrivacyNoticeLimits;
  default_content: PrivacyNoticeContent;
};

export async function fetchPublicPrivacyNotice(): Promise<{ content: PrivacyNoticeContent; version: number; updated_at: string | null }> {
  const res = await fetch('/api/privacy-notice', { credentials: 'include' });
  const json = await res.json().catch(() => ({}) as any);
  if (!res.ok || !json?.success) throw new Error(json?.message || 'The privacy notice could not be loaded.');
  return json.data;
}

export function newSectionId(): string {
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
