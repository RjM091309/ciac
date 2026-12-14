import { getSiteSettings } from './siteSettings';

// One-time cookie / activity-tracking / privacy consent shown on the login
// page before anyone can sign in. Stored per browser. Everyone is asked again
// when either changes:
// - CONSENT_VERSION: bump in code when the cookie notice itself changes materially;
// - the Privacy Notice version: an admin saving the notice with "ask everyone
//   to agree again" (Portal Settings → Privacy) raises it.

export const CONSENT_VERSION = 1;
const STORAGE_KEY = 'ciac.cookieConsent';

export type CookieConsent = {
  version: number;
  /** Privacy Notice version agreed to (consents saved before it existed = 1). */
  notice_version?: number;
  accepted_at: string;
  // True once a successful login has sent this consent to the server's
  // Audit Log, so it's recorded once rather than on every sign-in.
  recorded?: boolean;
};

function currentNoticeVersion(): number {
  return Number(getSiteSettings().privacy_notice?.version) || 1;
}

export function getCookieConsent(): CookieConsent | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || Number(parsed.version) !== CONSENT_VERSION || !parsed.accepted_at) return null;
    if ((Number(parsed.notice_version) || 1) < currentNoticeVersion()) return null;
    return parsed as CookieConsent;
  } catch {
    return null;
  }
}

export function saveCookieConsent(): CookieConsent {
  const consent: CookieConsent = {
    version: CONSENT_VERSION,
    notice_version: currentNoticeVersion(),
    accepted_at: new Date().toISOString(),
    recorded: false,
  };
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(consent));
  } catch {
    // Storage blocked (private mode, policy) — consent still holds for this page load.
  }
  return consent;
}

export function markCookieConsentRecorded() {
  const current = getCookieConsent();
  if (!current || current.recorded) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...current, recorded: true }));
  } catch {
    // ignore — worst case it's recorded again on the next sign-in
  }
}
