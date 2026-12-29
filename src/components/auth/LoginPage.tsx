import React, { useMemo, useState } from 'react';
import { AnimatePresence, motion, type Variants } from 'motion/react';
import { AlertTriangle, ArrowLeft, ArrowRight, CheckCircle2, Copy, Eye, EyeOff, Info, KeyRound, Mail, Moon, Smartphone, Sun, Wrench } from 'lucide-react';
import { passwordHint, validatePassword } from '../../lib/passwordPolicy';
import { bannerHeading, resolveLogo, useSiteSettings } from '../../lib/siteSettings';
import { getCookieConsent, markCookieConsentRecorded, saveCookieConsent, type CookieConsent as StoredConsent } from '../../lib/cookieConsent';
import { CookieConsent } from './CookieConsent';
import { AuthenticatorStoreLinks } from './AuthenticatorStoreLinks';
import { switchTheme } from '../../lib/themeSwitch';

type Enrollment = { otpauthUrl: string; secret: string; qrDataUrl: string };

type LoginResult = {
  ok: boolean;
  user?: { id: number; username: string; role?: string };
  message?: string;
  mfaRequired?: boolean;
  enrollmentRequired?: boolean;
  enrollment?: Enrollment;
  mustChangePassword?: boolean;
  maintenance?: boolean;
};

type ThemeMode = 'light' | 'dark';

function normalizeBaseUrl(url: string) {
  return String(url || '').replace(/\/+$/, '');
}

async function loginRequest(args: {
  backendUrl: string;
  username: string;
  password: string;
  token?: string;
  newPassword?: string;
  // Sent until one successful login has recorded it in the Audit Log.
  consent?: StoredConsent | null;
}): Promise<LoginResult> {
  const { backendUrl, username, password, token, newPassword, consent } = args;
  const res = await fetch(`${normalizeBaseUrl(backendUrl)}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({
      username,
      password,
      ...(token ? { token } : {}),
      ...(newPassword ? { newPassword } : {}),
      ...(consent && !consent.recorded
        ? { consent: { version: consent.version, notice_version: consent.notice_version ?? 1, accepted_at: consent.accepted_at } }
        : {}),
    }),
  });

  const json = await res.json().catch(() => ({} as any));
  if (res.ok && json?.success) {
    const u = json?.user || {};
    return { ok: true, user: { id: Number(u.id || 0), username: String(u.username || username), role: u.role } };
  }

  return {
    ok: false,
    message: String(json?.message || 'Login failed.'),
    mfaRequired: Boolean(json?.mfaRequired),
    enrollmentRequired: Boolean(json?.enrollmentRequired),
    enrollment: json?.enrollment,
    mustChangePassword: Boolean(json?.mustChangePassword),
    maintenance: Boolean(json?.maintenance),
  };
}

const EMPTY_USER = { id: 0, username: '' };

/** Maintenance / announcement box above the sign-in form. */
function LoginNotice({
  tone,
  icon,
  title,
  children,
}: {
  tone: 'info' | 'warning';
  icon: React.ReactNode;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      role={tone === 'warning' ? 'alert' : 'status'}
      className="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[13px] leading-snug"
      style={{
        borderColor: tone === 'warning' ? 'rgba(245,158,11,.45)' : 'var(--input-border)',
        backgroundColor: tone === 'warning' ? 'rgba(245,158,11,.12)' : 'var(--input-bg)',
        color: 'var(--text)',
      }}
    >
      <span className="mt-px shrink-0" style={{ color: tone === 'warning' ? '#f59e0b' : 'var(--text-secondary)' }}>
        {icon}
      </span>
      <div className="min-w-0 break-words">
        {title ? <div className="font-bold mb-0.5">{title}</div> : null}
        {children}
      </div>
    </div>
  );
}

/** Privacy / Terms: an https link from Portal Settings, opened in a new tab;
 * falls back to `fallbackHref` (an in-app page, e.g. /privacy) or, without
 * one, to a "not configured" note. */
function FooterLink({
  href,
  label,
  onMissing,
  fallbackHref,
}: {
  href: string;
  label: string;
  onMissing: () => void;
  fallbackHref?: string;
}) {
  // The server only stores https:// links; checked again so nothing else
  // (javascript:, data:) could ever end up in an href here.
  const target = href && /^https:\/\//i.test(href) ? href : fallbackHref && fallbackHref.startsWith('/') ? fallbackHref : '';
  if (target) {
    return (
      <a href={target} target="_blank" rel="noopener noreferrer" className="hover:opacity-80">
        {label}
      </a>
    );
  }
  return (
    <button type="button" className="hover:opacity-80" onClick={onMissing}>
      {label}
    </button>
  );
}

/** Staggered reveal for the sign-in form: the container staggers its
 * children, each item fades up. On mobile it plays when the bottom sheet
 * opens; at xl, on mount. */
const revealContainer: Variants = {
  hidden: {},
  shown: { transition: { staggerChildren: 0.06, delayChildren: 0.15 } },
};
const revealItem: Variants = {
  hidden: { opacity: 0, y: 16 },
  shown: { opacity: 1, y: 0, transition: { duration: 0.35, ease: 'easeOut' } },
};

function useIsDesktop() {
  const query = '(min-width: 1280px)';
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  React.useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, []);
  return matches;
}

/** Abstract backdrop for the sign-in panel: concentric arcs (a bridge / radar
 * sweep) from the bottom-right, two flight-path curves, a fading dot grid and
 * soft orange/blue glows. White strokes at low opacity so it works on both
 * the light-mode navy and the dark theme's black. The dark tone drops the
 * colored glows (blue reads off-palette and orange turns muddy on black) for a
 * faint white one, keeping only the orange arc as an accent. Sits at z -1
 * inside the panel's `isolate` stacking context: above the panel background,
 * below the form. */
function SignInPanelBackdrop({ tone }: { tone: 'light' | 'dark' }) {
  const dark = tone === 'dark';
  const arcs = [240, 360, 480, 600, 720, 840, 960];
  return (
    <div aria-hidden="true" className="absolute inset-0 -z-10 overflow-hidden pointer-events-none select-none">
      <svg className="absolute inset-0 h-full w-full" viewBox="0 0 800 1000" preserveAspectRatio="xMidYMid slice">
        <defs>
          <radialGradient id="signin-glow-orange" cx="0" cy="1" r="0.75">
            <stop offset="0" stopColor="var(--signin-accent)" stopOpacity="0.28" />
            <stop offset="1" stopColor="var(--signin-accent)" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="signin-glow-blue" cx="1" cy="0" r="0.8">
            <stop offset="0" stopColor={dark ? '#ffffff' : '#7C8CFF'} stopOpacity={dark ? 0.07 : 0.32} />
            <stop offset="1" stopColor="#7C8CFF" stopOpacity="0" />
          </radialGradient>
          <linearGradient id="signin-path-fade" x1="0" y1="1" x2="1" y2="0">
            <stop offset="0" stopColor="#ffffff" stopOpacity="0" />
            <stop offset="0.5" stopColor="#ffffff" stopOpacity="0.35" />
            <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
          </linearGradient>
          <pattern id="signin-dots" width="22" height="22" patternUnits="userSpaceOnUse">
            <circle cx="1.5" cy="1.5" r="1.2" fill="#ffffff" fillOpacity="0.22" />
          </pattern>
          <radialGradient id="signin-dots-fade" cx="0.15" cy="0.12" r="0.55">
            <stop offset="0" stopColor="#ffffff" stopOpacity="1" />
            <stop offset="1" stopColor="#ffffff" stopOpacity="0" />
          </radialGradient>
          <mask id="signin-dots-mask">
            <rect width="800" height="1000" fill="url(#signin-dots-fade)" />
          </mask>
        </defs>

        <rect width="800" height="1000" fill="url(#signin-glow-blue)" />
        {!dark && <rect width="800" height="1000" fill="url(#signin-glow-orange)" />}
        <rect width="800" height="1000" fill="url(#signin-dots)" mask="url(#signin-dots-mask)" />

        {arcs.map((r, i) => (
          <circle
            key={r}
            cx="860"
            cy="1080"
            r={r}
            fill="none"
            stroke="#ffffff"
            strokeOpacity={0.14 - i * 0.015}
            strokeWidth="1"
          />
        ))}
        {/* One arc picked out in the brand orange. */}
        <circle
          cx="860"
          cy="1080"
          r="480"
          fill="none"
          stroke="var(--signin-accent)"
          strokeOpacity="0.55"
          strokeWidth="2"
          strokeDasharray="120 2900"
          strokeDashoffset="-2150"
          strokeLinecap="round"
        />

        <path d="M -40 820 C 200 700, 380 420, 860 90" fill="none" stroke="url(#signin-path-fade)" strokeWidth="1.5" />
        <path
          d="M -40 900 C 260 800, 480 560, 860 300"
          fill="none"
          stroke="url(#signin-path-fade)"
          strokeWidth="1.2"
          strokeDasharray="2 10"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
}

export function LoginPage(props: {
  backendUrl: string;
  /** Present (and truthy) when the URL is an emailed reset link
   * (/reset-password?token=...) — forces straight into the resetPassword
   * step regardless of any in-progress login attempt. */
  resetToken?: string | null;
  /** Called once a reset link has been consumed (success or "start over"),
   * so App.tsx can drop ?token=... from the URL. */
  onResetHandled: () => void;
  /** Explanation for an automatic sign-out (e.g. idle timeout), shown until
   * the user does something else on this screen. */
  notice?: string | null;
  onLoggedIn: (user: { id: number; username: string; role?: string }) => void;
}) {
  const backend = useMemo(() => normalizeBaseUrl(props.backendUrl), [props.backendUrl]);
  // Cookie / activity-logging consent — shown once per browser, before the
  // first sign-in, and required to sign in (see CookieConsent.tsx).
  const [consent, setConsent] = useState<StoredConsent | null>(() => getCookieConsent());
  const [consentOpen, setConsentOpen] = useState(() => !getCookieConsent());
  // Names, images and rules from Portal Settings (src/lib/siteSettings.ts).
  const site = useSiteSettings();
  const brand = site.branding;

  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [mfaRequired, setMfaRequired] = useState(false);
  const [enrollment, setEnrollment] = useState<Enrollment | null>(null);
  const [mustChangePassword, setMustChangePassword] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [confirmNewPassword, setConfirmNewPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showNewPassword, setShowNewPassword] = useState(false);

  // "Forgot password?" — request-a-link step, independent of the login
  // attempt state machine above (it never touches username/password).
  const [forgotStep, setForgotStep] = useState<'none' | 'email' | 'sent'>('none');
  const [forgotEmail, setForgotEmail] = useState('');

  // Completing an emailed reset link (props.resetToken present).
  const [resetNewPassword, setResetNewPassword] = useState('');
  const [confirmResetPassword, setConfirmResetPassword] = useState('');
  const [showResetPassword, setShowResetPassword] = useState(false);
  const [resetDone, setResetDone] = useState(false);

  const [theme, setTheme] = useState<ThemeMode>(() => {
    if (typeof window === 'undefined') return 'dark';
    const stored = window.localStorage.getItem('theme');
    if (stored === 'light' || stored === 'dark') return stored;
    return 'dark';
  });
  // Mobile only (below xl): a full-screen photo intro comes first, and its
  // Continue button slides the sign-in form in. Skipped when the visitor
  // arrives with something to act on (reset link, sign-out notice).
  const [mobileFormOpen, setMobileFormOpen] = useState(() => Boolean(props.resetToken || props.notice));
  const isDesktop = useIsDesktop();
  const formRevealed = isDesktop || mobileFormOpen;
  const [submitting, setSubmitting] = useState(false);
  const [message, setMessage] = useState<{ type: 'muted' | 'error' | 'success'; text: string }>(() =>
    props.notice ? { type: 'error', text: props.notice } : { type: 'muted', text: '' }
  );

  const step: 'credentials' | 'enroll' | 'mfa' | 'forceChangePassword' | 'forgotEmail' | 'forgotSent' | 'resetPassword' =
    props.resetToken
      ? 'resetPassword'
      : forgotStep === 'email'
        ? 'forgotEmail'
        : forgotStep === 'sent'
          ? 'forgotSent'
          : mustChangePassword
            ? 'forceChangePassword'
            : enrollment
              ? 'enroll'
              : mfaRequired
                ? 'mfa'
                : 'credentials';
  const codeStep = step === 'enroll' || step === 'mfa';
  const newPasswordError = newPassword ? validatePassword(newPassword) : null;
  const canSubmitNewPassword =
    Boolean(newPassword) && !newPasswordError && newPassword === confirmNewPassword;

  const resetPasswordError = resetNewPassword ? validatePassword(resetNewPassword) : null;
  const canSubmitReset =
    Boolean(resetNewPassword) && !resetPasswordError && resetNewPassword === confirmResetPassword;

  // Layout effect so a theme switch (lib/themeSwitch.ts) has the class on the
  // page before the new view is captured.
  React.useLayoutEffect(() => {
    if (theme === 'dark') document.documentElement.classList.add('dark');
    else document.documentElement.classList.remove('dark');
    window.localStorage.setItem('theme', theme);
  }, [theme]);

  function resetToCredentials() {
    setMfaRequired(false);
    setEnrollment(null);
    setMustChangePassword(false);
    setNewPassword('');
    setConfirmNewPassword('');
    setCode('');
    setForgotStep('none');
    setForgotEmail('');
    setMessage({ type: 'muted', text: '' });
  }

  /** Leaves the "forgot password" flow entirely, back to the credentials
   * form — including dropping ?token=... from the URL when the visitor
   * arrived via an emailed reset link, so a page refresh doesn't dump them
   * back into resetPassword. */
  function backToSignIn() {
    resetToCredentials();
    if (props.resetToken) props.onResetHandled();
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();

    if (step === 'forgotEmail') {
      if (!forgotEmail.trim()) return;
      setMessage({ type: 'muted', text: '' });
      setSubmitting(true);
      try {
        const res = await fetch(`${backend}/api/auth/forgot-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ email: forgotEmail.trim() }),
        });
        const json = await res.json().catch(() => ({} as any));
        if (!res.ok || !json?.success) throw new Error(json?.message || 'Something went wrong. Please try again.');
        setForgotStep('sent');
      } catch (err: any) {
        setMessage({ type: 'error', text: err?.message || 'Something went wrong. Please try again.' });
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (step === 'resetPassword') {
      if (!canSubmitReset || !props.resetToken) return;
      setMessage({ type: 'muted', text: '' });
      setSubmitting(true);
      try {
        const res = await fetch(`${backend}/api/auth/reset-password`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ token: props.resetToken, newPassword: resetNewPassword }),
        });
        const json = await res.json().catch(() => ({} as any));
        if (!res.ok || !json?.success) throw new Error(json?.message || 'This reset link is invalid or has expired.');
        setResetDone(true);
      } catch (err: any) {
        setMessage({ type: 'error', text: err?.message || 'This reset link is invalid or has expired.' });
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (step === 'forceChangePassword' && !canSubmitNewPassword) return;
    setMessage({ type: 'muted', text: '' });
    setSubmitting(true);
    // Captured before state updates below: true only when the user was already
    // being shown the code field or force-change form (i.e. this submit is a
    // retry), so a first-time transition into enroll/mfa/forceChangePassword
    // isn't mistaken for a failed attempt.
    const wasCodeStep = codeStep;
    const wasForceChangeStep = step === 'forceChangePassword';
    if (!consent) {
      setConsentOpen(true);
      return;
    }
    try {
      const result = await loginRequest({
        backendUrl: backend,
        username: username.trim(),
        password,
        token: codeStep ? code.replace(/\D/g, '') : undefined,
        newPassword: step === 'forceChangePassword' ? newPassword : undefined,
        consent,
      });

      if (!result.ok) {
        // The force-change request just replaced this account's real
        // password in the DB with `newPassword` — if it wasn't rejected for
        // a password reason, every request from here on (the TOTP code
        // included) must authenticate with that new password, not the old
        // temp one still sitting in `password` state.
        if (wasForceChangeStep && !result.mustChangePassword) {
          setPassword(newPassword);
        }
        if (result.mustChangePassword) {
          setMustChangePassword(true);
          setMfaRequired(false);
          setEnrollment(null);
          setCode('');
        } else if (result.enrollmentRequired && result.enrollment) {
          setEnrollment(result.enrollment);
          setMfaRequired(false);
          setMustChangePassword(false);
          setCode('');
        } else if (result.mfaRequired) {
          setMfaRequired(true);
          setEnrollment(null);
          setMustChangePassword(false);
          setCode('');
        }
        const isStepPrompt =
          !wasCodeStep && !wasForceChangeStep && (result.enrollmentRequired || result.mfaRequired || result.mustChangePassword);
        setMessage({
          type: isStepPrompt ? 'muted' : 'error',
          text: result.message || 'Login failed.',
        });
        return;
      }

      setMessage({ type: 'success', text: 'Login successful. Redirecting…' });
      markCookieConsentRecorded();
      props.onLoggedIn(result.user || EMPTY_USER);
    } catch {
      setMessage({ type: 'error', text: 'Login error. Please try again.' });
    } finally {
      setSubmitting(false);
    }
  }

  // Portal Settings images. The built-in partner artwork has black lettering
  // with a white-lettered variant for dark mode; the built-in login logo is
  // black-only and inverted on dark backgrounds. Uploaded ones follow the
  // admin's dark-mode choice (resolveLogo).
  const partnerLogo = resolveLogo(site.assets.partner_logo, theme === 'dark');
  const loginLogoDesktop = resolveLogo(site.assets.login_logo, theme === 'dark');
  // Over the navy header once the mobile sheet opens, the logo sits on a dark
  // background even in light mode.
  const loginLogoMobile = resolveLogo(site.assets.login_logo, theme === 'dark' || mobileFormOpen);
  const backgroundSrc = site.assets.login_background.url || site.assets.login_background.builtin;
  const logoAlt = `${brand.org_short_name} — ${brand.org_name}`;
  const idleLabel = `${site.security.idle_timeout_minutes}m`;
  // The headline was sized for "BRIDGE+"; a longer name (up to 40 characters)
  // steps down a size and may wrap, so it never runs off a phone screen.
  const longName = brand.portal_name.length > 12;

  const messageColor =
    message.type === 'error'
      ? 'var(--errorColor)'
      : message.type === 'success'
        ? 'var(--trend-growth)'
        : 'var(--text-secondary)';

  // Mobile only: the sign-in panel is a bottom sheet that rises over the
  // intro photo once Continue is tapped. `xl:contents` drops the wrapper box
  // at xl, so the panel lays out as a normal split-screen column there.
  const sheetClass = `max-xl:fixed max-xl:inset-x-0 max-xl:bottom-0 max-xl:top-[4.75rem] max-xl:z-[45] max-xl:overflow-y-auto max-xl:overscroll-contain max-xl:border-t max-xl:transition-transform max-xl:duration-500 max-xl:ease-[cubic-bezier(0.32,0.72,0,1)] xl:contents ${
    mobileFormOpen ? 'max-xl:translate-y-0' : 'max-xl:translate-y-full'
  }`;

  return (
    <>
    <CookieConsent
      open={consentOpen}
      privacyUrl={brand.privacy_url}
      onAccept={() => {
        setConsent(saveCookieConsent());
        setConsentOpen(false);
      }}
    />
    <div
      className="min-h-screen flex flex-col xl:flex-row overflow-x-hidden transition-all duration-300"
      style={{ backgroundColor: 'var(--background)', color: 'var(--foreground)' }}
    >
      {/* Mobile intro: photo background with the BRIDGE+ pitch, themed like
          the desktop left panel. Stays behind the sign-in sheet once it
          opens, blurred and dimmed, with only the CIAC logo left showing
          above the sheet. */}
      <div
        className="xl:hidden fixed inset-0 z-40 flex flex-col overflow-hidden"
        aria-hidden={mobileFormOpen}
        style={{ pointerEvents: mobileFormOpen ? 'none' : undefined, backgroundColor: 'var(--surface)', color: 'var(--text)' }}
      >
        <motion.div
          className="absolute inset-0 bg-cover bg-center pointer-events-none"
          style={{ backgroundImage: `url("${backgroundSrc}")` }}
          initial={false}
          animate={mobileFormOpen ? { scale: 1.08, filter: 'blur(6px)' } : { scale: 1, filter: 'blur(0px)' }}
          transition={{ duration: 0.6, ease: 'easeOut' }}
        />
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'linear-gradient(to bottom, color-mix(in oklab, var(--surface) 92%, transparent) 0%, color-mix(in oklab, var(--surface) 78%, transparent) 50%, color-mix(in oklab, var(--surface) 40%, transparent) 100%)',
          }}
        />
        {/* Fades in as the sheet opens so the strip left above it reads as
            the sign-in header: navy in light mode, surface in dark. */}
        <motion.div
          className="absolute inset-0 pointer-events-none"
          style={{ backgroundColor: theme === 'light' ? 'var(--brand-navy)' : 'var(--surface)' }}
          initial={false}
          animate={{ opacity: mobileFormOpen ? 1 : 0 }}
          transition={{ duration: 0.5 }}
        />

        {loginLogoMobile.src ? (
          <img
            src={loginLogoMobile.src}
            alt={logoAlt}
            className="relative z-10 mt-5 ml-5 sm:mt-6 sm:ml-8 h-11 sm:h-12 w-auto max-w-[70vw] object-contain self-start pointer-events-none select-none"
            style={{
              filter: loginLogoMobile.invert ? 'invert(1)' : 'none',
              transition: 'filter 0.5s ease-out',
            }}
          />
        ) : null}

        <motion.div
          className="relative z-10 flex-1 flex flex-col overflow-y-auto"
          initial={false}
          animate={mobileFormOpen ? { opacity: 0, y: -24 } : { opacity: 1, y: 0 }}
          transition={{ duration: 0.35, ease: 'easeOut' }}
        >
          <div className="relative z-10 flex-1 flex items-center px-6 sm:px-12 py-10">
            <div className="max-w-xl">
              <h1 className="mb-6">
                <span
                  className={`block ${longName ? 'text-4xl sm:text-5xl' : 'text-6xl sm:text-7xl'} font-bold leading-[0.95] tracking-tighter [overflow-wrap:anywhere]`}
                  style={theme === 'light' ? { color: 'var(--brand-navy)' } : undefined}
                >
                  {brand.portal_name}
                </span>
                {brand.portal_tagline ? (
                  <span className="block mt-4 text-xl sm:text-2xl font-semibold leading-snug tracking-tight text-secondary">
                    {brand.portal_tagline}
                  </span>
                ) : null}
              </h1>

              {brand.login_subtitle ? (
                <p className="text-base sm:text-lg text-secondary max-w-md leading-relaxed mb-8">{brand.login_subtitle}</p>
              ) : null}

              <div className="flex items-center justify-center gap-8 mb-10">
                <div className="flex flex-col items-center">
                  <span className="text-2xl sm:text-3xl font-bold">{idleLabel}</span>
                  <span className="text-[11px] uppercase tracking-widest text-secondary">Idle timeout</span>
                </div>
                <div className="w-px h-10 bg-border" />
                <div className="flex flex-col items-center">
                  <span className="text-2xl sm:text-3xl font-bold">2FA</span>
                  <span className="text-[11px] uppercase tracking-widest text-secondary">Authenticator app</span>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setMobileFormOpen(true)}
                className="w-full sm:w-auto sm:px-12 font-bold py-4 rounded-xl active:scale-[0.98] transition-all flex items-center justify-center gap-3 shadow-xl min-h-[48px] cursor-pointer"
                style={
                  theme === 'light'
                    ? { backgroundColor: 'var(--brand-navy)', color: '#ffffff', boxShadow: '0 10px 30px color-mix(in srgb, var(--brand-navy) 30%, transparent)' }
                    : { backgroundColor: '#ffffff', color: 'var(--brand-navy)', boxShadow: '0 10px 30px rgba(0, 0, 0, 0.35)' }
                }
              >
                Continue
                <ArrowRight size={18} />
              </button>
            </div>
          </div>

          {partnerLogo.src ? (
            <img
              src={partnerLogo.src}
              alt="Partner logo"
              className="relative z-10 self-end mr-5 mb-6 sm:mr-8 sm:mb-8 w-[170px] sm:w-[220px] object-contain opacity-80 pointer-events-none select-none"
              style={partnerLogo.invert ? { filter: 'invert(1)' } : undefined}
            />
          ) : null}
        </motion.div>
      </div>

      <button
        onClick={() => switchTheme(() => setTheme((p) => (p === 'dark' ? 'light' : 'dark')))}
        className="fixed top-3 right-3 sm:top-4 sm:right-4 xl:top-6 xl:right-6 p-2.5 sm:p-3 rounded-full control-btn touch-target z-50 backdrop-blur-md"
        // Light mode: white-on-navy over the navy sign-in panel (split layout)
        // or the navy mobile header; dark-on-light over the mobile intro.
        style={{
          backgroundColor:
            theme === 'light' && formRevealed ? 'rgba(255, 255, 255, 0.12)' : 'color-mix(in oklab, var(--surface) 78%, transparent)',
          color: theme === 'light' && formRevealed ? '#ffffff' : 'var(--text)',
          border: 'none',
          boxShadow: 'none',
        }}
        aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
        type="button"
      >
        {theme === 'dark' ? <Sun size={20} /> : <Moon size={20} />}
      </button>

      <div
        className="hidden xl:flex xl:w-1/2 relative items-center justify-center p-12 overflow-hidden border-r"
        style={{
          backgroundColor: 'var(--surface)',
          borderColor: 'var(--border)',
        }}
      >
        {/* Photo background washed out by a surface-colored fade: heaviest
            behind the headline, thinning toward the bottom so the building
            shows through. Uses --surface so it's a white tint in light mode
            and a dark one in dark mode. */}
        <div
          className="absolute inset-0 bg-cover bg-center pointer-events-none"
          style={{ backgroundImage: `url("${backgroundSrc}")` }}
        />
        <div
          className="absolute inset-0 pointer-events-none"
          style={{
            background:
              'linear-gradient(to bottom, color-mix(in oklab, var(--surface) 92%, transparent) 0%, color-mix(in oklab, var(--surface) 82%, transparent) 55%, color-mix(in oklab, var(--surface) 45%, transparent) 100%)',
          }}
        />

        <div className="absolute top-0 left-0 w-full h-full opacity-30 pointer-events-none">
          <div className="absolute top-[-10%] left-[-10%] w-[60%] h-[60%] rounded-full bg-primary/10 blur-[120px] animate-pulse" />
          <div className="absolute bottom-[-10%] right-[-10%] w-[50%] h-[50%] rounded-full bg-primary/5 blur-[100px]" />
        </div>

        {loginLogoDesktop.src ? (
          <img
            src={loginLogoDesktop.src}
            alt={logoAlt}
            className="absolute top-8 left-8 2xl:top-10 2xl:left-10 z-10 h-14 2xl:h-16 w-auto max-w-[40%] object-contain pointer-events-none select-none"
            style={loginLogoDesktop.invert ? { filter: 'invert(1)' } : undefined}
          />
        ) : null}

        {partnerLogo.src ? (
          <img
            src={partnerLogo.src}
            alt="Partner logo"
            className="absolute bottom-8 right-8 2xl:bottom-10 2xl:right-10 z-10 w-[220px] 2xl:w-[260px] object-contain opacity-60 pointer-events-none select-none"
            style={partnerLogo.invert ? { filter: 'invert(1)' } : undefined}
          />
        ) : null}

        <div className="relative z-10 max-w-xl">
          <motion.div initial={{ opacity: 0, x: -30 }} animate={{ opacity: 1, x: 0 }} transition={{ duration: 0.8, ease: 'easeOut' }}>
            <h1 className="mb-8">
              <span
                className={`block ${
                  longName ? 'text-4xl xl:text-5xl 2xl:text-6xl' : 'text-5xl md:text-6xl xl:text-7xl 2xl:text-8xl'
                } font-bold leading-[0.95] tracking-tighter [overflow-wrap:anywhere]`}
                // Same navy as the light-mode sign-in panel.
                style={theme === 'light' ? { color: 'var(--brand-navy)' } : undefined}
              >
                {brand.portal_name}
              </span>
              {brand.portal_tagline ? (
                <span className="block mt-5 text-xl xl:text-2xl 2xl:text-3xl font-semibold leading-snug tracking-tight text-secondary">
                  {brand.portal_tagline}
                </span>
              ) : null}
            </h1>

            {brand.login_subtitle ? (
              <p className="text-lg text-secondary max-w-md leading-relaxed mb-10">{brand.login_subtitle}</p>
            ) : null}

            <div className="flex items-center gap-8">
              <div className="flex flex-col">
                <span className="text-3xl font-bold">{idleLabel}</span>
                <span className="text-xs uppercase tracking-widest text-secondary">Idle timeout</span>
              </div>
              <div className="w-px h-10 bg-border" />
              <div className="flex flex-col">
                <span className="text-3xl font-bold">2FA</span>
                <span className="text-xs uppercase tracking-widest text-secondary">Authenticator app</span>
              </div>
            </div>
          </motion.div>
        </div>

        <div className="absolute right-8 top-1/2 -translate-y-1/2 hidden xl:block">
          <span className="writing-mode-vertical text-[10px] uppercase tracking-[0.4em] text-secondary opacity-50 rotate-180">
            {brand.org_short_name} • LOCATOR &amp; COMPLIANCE PORTAL
          </span>
        </div>
      </div>

      <div
        className={sheetClass}
        // Same color as the panel inside it, so no lighter fringe shows along
        // the sheet's rounded corners on mobile.
        style={
          theme === 'light'
            ? { backgroundColor: 'var(--brand-navy)', borderColor: 'rgba(255, 255, 255, 0.12)' }
            : { backgroundColor: 'var(--background)', borderColor: 'var(--border)' }
        }
        inert={!formRevealed || undefined}
      >
      <div
        className="flex-1 flex flex-col items-center justify-center px-4 pt-10 pb-6 sm:px-8 sm:pt-12 sm:pb-8 xl:p-24 relative isolate max-xl:min-h-full"
        // Light mode only: navy panel, with the theme tokens re-scoped so text,
        // inputs and the submit button stay legible on the dark background.
        style={
          theme === 'light'
            ? ({
            backgroundColor: 'var(--brand-navy)',
            color: '#ffffff',
            '--text': '#ffffff',
            '--foreground': '#ffffff',
            '--text-secondary': 'rgba(255, 255, 255, 0.72)',
            '--input-bg': 'rgba(255, 255, 255, 0.08)',
            // 8% white flattened over the navy, for autofilled inputs.
            '--input-autofill-bg': 'color-mix(in srgb, #ffffff 8%, var(--brand-navy))',
            '--input-border': 'rgba(255, 255, 255, 0.22)',
            '--nav-active-bg': '#ffffff',
            '--nav-active-text': 'var(--brand-navy)',
          } as React.CSSProperties)
            : undefined
        }
      >
        <SignInPanelBackdrop tone={theme} />

        <motion.div
          initial="hidden"
          animate={formRevealed ? 'shown' : 'hidden'}
          variants={revealContainer}
          className="w-full max-w-[420px] min-w-0"
        >
          {site.maintenance.enabled || site.banner ? (
            <motion.div variants={revealItem} className="mb-6 space-y-2">
              {site.maintenance.enabled ? (
                <LoginNotice tone="warning" icon={<Wrench size={15} />} title="Under maintenance">
                  {site.maintenance.message} Administrators can still sign in.
                </LoginNotice>
              ) : null}
              {site.banner ? (
                <LoginNotice
                  tone={site.banner.level === 'info' ? 'info' : 'warning'}
                  icon={site.banner.level === 'info' ? <Info size={15} /> : <AlertTriangle size={15} />}
                  title={bannerHeading(site.banner)}
                >
                  {site.banner.message}
                </LoginNotice>
              ) : null}
            </motion.div>
          ) : null}

          <motion.div variants={revealItem} className="mb-7 sm:mb-10">
            <h2 className="text-3xl sm:text-4xl font-bold tracking-tight mb-2 sm:mb-3">
              {step === 'enroll'
                ? 'Set up two-factor'
                : step === 'forceChangePassword'
                  ? 'Set a new password'
                  : step === 'forgotEmail'
                    ? 'Reset your password'
                    : step === 'forgotSent'
                      ? 'Check your email'
                      : step === 'resetPassword'
                        ? resetDone
                          ? 'Password updated'
                          : 'Set a new password'
                        : 'Sign in'}
            </h2>
            <p className="text-secondary">
              {step === 'enroll'
                ? 'Add this account to your authenticator app to finish signing in.'
                : step === 'forceChangePassword'
                  ? 'Your password needs to be changed (reset by an administrator, or it has expired). Choose a new one to continue.'
                  : step === 'forgotEmail'
                    ? "Enter the email on your account and we'll send you a link to reset your password."
                    : step === 'forgotSent'
                      ? `We've sent a password reset link to ${forgotEmail}. It expires in 30 minutes.`
                      : step === 'resetPassword'
                        ? resetDone
                          ? 'You can now sign in with your new password.'
                          : 'Choose a new password for your account.'
                        : 'Welcome back to your workspace.'}
            </p>
          </motion.div>

          <motion.form variants={revealContainer} onSubmit={onSubmit} className="space-y-5 sm:space-y-6" autoComplete="off">
            {step === 'credentials' || step === 'mfa' || step === 'forceChangePassword' ? (
              <>
                <motion.div variants={revealItem} className="space-y-2">
                  <div className="flex items-center justify-between ml-1">
                    <label className="text-xs font-bold uppercase tracking-widest text-secondary" htmlFor="username">
                      Username or email
                    </label>
                  </div>
                  <input
                    id="username"
                    type="text"
                    placeholder="your.username or you@email.com"
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value);
                      setMfaRequired(false);
                    }}
                    className="input-field w-full px-4 sm:px-5 py-3.5 sm:py-4 text-base sm:text-sm focus:border-primary transition-all duration-300"
                    required
                    disabled={mfaRequired || mustChangePassword}
                  />
                </motion.div>

                <motion.div variants={revealItem} className="space-y-2">
                  <div className="flex items-center justify-between ml-1">
                    <label className="text-xs font-bold uppercase tracking-widest text-secondary" htmlFor="password">
                      Password
                    </label>
                    <button
                      type="button"
                      className="text-xs font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
                      onClick={() => {
                        setForgotEmail(username.includes('@') ? username : '');
                        setMessage({ type: 'muted', text: '' });
                        setForgotStep('email');
                      }}
                    >
                      Forgot?
                    </button>
                  </div>
                  <div className="relative">
                    <input
                      id="password"
                      type={showPassword ? 'text' : 'password'}
                      placeholder="••••••••"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value);
                        setMfaRequired(false);
                      }}
                      className="input-field w-full px-4 sm:px-5 py-3.5 sm:py-4 pr-12 sm:pr-14 text-base sm:text-sm focus:border-primary transition-all duration-300"
                      required
                      disabled={mfaRequired || mustChangePassword}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((p) => !p)}
                      className="absolute right-2.5 sm:right-4 top-1/2 -translate-y-1/2 text-secondary hover:text-primary transition-colors p-2 cursor-pointer min-h-[40px] min-w-[40px] flex items-center justify-center"
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                    >
                      {showPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                    </button>
                  </div>
                </motion.div>
              </>
            ) : null}

            <AnimatePresence>
              {step === 'enroll' && enrollment ? (
                <motion.div
                  key="enroll"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="space-y-4"
                >
                  <ol className="text-[13px] text-secondary space-y-1.5 list-decimal ml-4">
                    <li>
                      <AuthenticatorStoreLinks />
                    </li>
                    <li>
                      On this phone, tap{' '}
                      <a href={enrollment.otpauthUrl} className="font-semibold underline" style={{ color: 'var(--text)' }}>
                        Add to Authenticator
                      </a>
                      {' '}— or scan the QR from another device.
                    </li>
                    <li>Enter the 6-digit code the app shows below.</li>
                  </ol>

                  <div className="flex flex-col items-center gap-3">
                    <img
                      src={enrollment.qrDataUrl}
                      alt="Authenticator QR code"
                      className="w-40 h-40 rounded-lg bg-white p-2"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(enrollment.secret).then(
                          () => setMessage({ type: 'muted', text: 'Setup key copied.' }),
                          () => setMessage({ type: 'error', text: 'Copy failed.' }),
                        );
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-[11px] font-mono break-all cursor-pointer"
                      style={{ borderColor: 'var(--border)', color: 'var(--text)' }}
                      title="Copy setup key"
                    >
                      <Copy size={12} className="shrink-0" />
                      {enrollment.secret}
                    </button>
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>

            <AnimatePresence>
              {codeStep ? (
                <motion.div
                  key="code"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="space-y-2"
                >
                  <div className="flex items-center justify-between ml-1">
                    <label className="text-xs font-bold uppercase tracking-widest text-secondary" htmlFor="auth-code">
                      Authenticator code
                    </label>
                    <button
                      type="button"
                      className="text-xs font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
                      onClick={resetToCredentials}
                    >
                      Start over
                    </button>
                  </div>
                  <input
                    id="auth-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={6}
                    placeholder="123456"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                    className="input-field w-full px-4 sm:px-5 py-3.5 sm:py-4 text-base sm:text-sm tracking-[0.4em] focus:border-primary transition-all duration-300"
                    required
                  />
                  {step === 'mfa' ? (
                    <p className="text-[11px] text-secondary ml-1">
                      {/* The issuer is Portal Settings' "Authenticator app name"
                          (server/lib/totp.js). Authenticator apps keep the label they
                          were set up with, e.g. "3CORE Portal" from before the rebrand. */}
                      Open your authenticator app and enter the current 6-digit code for {site.security.authenticator_name}
                      (it may show an older name, such as 3CORE Portal, if you set up 2FA before a name change).
                    </p>
                  ) : null}
                </motion.div>
              ) : null}
            </AnimatePresence>

            <AnimatePresence>
              {step === 'forceChangePassword' ? (
                <motion.div
                  key="force-change-password"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="space-y-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between ml-1">
                      <label className="text-xs font-bold uppercase tracking-widest text-secondary" htmlFor="new-password">
                        New password
                      </label>
                      <button
                        type="button"
                        className="text-xs font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
                        onClick={resetToCredentials}
                      >
                        Start over
                      </button>
                    </div>
                    <div className="relative">
                      <input
                        id="new-password"
                        type={showNewPassword ? 'text' : 'password'}
                        placeholder="••••••••"
                        value={newPassword}
                        onChange={(e) => setNewPassword(e.target.value)}
                        className="input-field w-full px-4 sm:px-5 py-3.5 sm:py-4 pr-12 sm:pr-14 text-base sm:text-sm focus:border-primary transition-all duration-300"
                        required
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => setShowNewPassword((p) => !p)}
                        className="absolute right-2.5 sm:right-4 top-1/2 -translate-y-1/2 text-secondary hover:text-primary transition-colors p-2 cursor-pointer min-h-[40px] min-w-[40px] flex items-center justify-center"
                        aria-label={showNewPassword ? 'Hide password' : 'Show password'}
                      >
                        {showNewPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                      </button>
                    </div>
                    <p className="text-[11px] ml-1" style={{ color: newPasswordError ? 'var(--errorColor)' : 'var(--text-secondary)' }}>
                      {newPasswordError || passwordHint()}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-bold uppercase tracking-widest text-secondary ml-1" htmlFor="confirm-new-password">
                      Confirm new password
                    </label>
                    <input
                      id="confirm-new-password"
                      type={showNewPassword ? 'text' : 'password'}
                      placeholder="••••••••"
                      value={confirmNewPassword}
                      onChange={(e) => setConfirmNewPassword(e.target.value)}
                      className="input-field w-full px-4 sm:px-5 py-3.5 sm:py-4 text-base sm:text-sm focus:border-primary transition-all duration-300"
                      required
                    />
                    {confirmNewPassword && confirmNewPassword !== newPassword ? (
                      <p className="text-[11px] ml-1" style={{ color: 'var(--errorColor)' }}>
                        Passwords don't match.
                      </p>
                    ) : null}
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>

            <AnimatePresence>
              {step === 'forgotEmail' ? (
                <motion.div
                  key="forgot-email"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="space-y-2"
                >
                  <div className="flex items-center justify-between ml-1">
                    <label className="text-xs font-bold uppercase tracking-widest text-secondary" htmlFor="forgot-email">
                      Email
                    </label>
                    <button
                      type="button"
                      className="text-xs font-medium text-secondary hover:text-primary transition-colors cursor-pointer"
                      onClick={backToSignIn}
                    >
                      Back to sign in
                    </button>
                  </div>
                  <input
                    id="forgot-email"
                    type="email"
                    placeholder="you@example.com"
                    value={forgotEmail}
                    onChange={(e) => setForgotEmail(e.target.value)}
                    className="input-field w-full px-4 sm:px-5 py-3.5 sm:py-4 text-base sm:text-sm focus:border-primary transition-all duration-300"
                    required
                    autoFocus
                  />
                </motion.div>
              ) : null}
            </AnimatePresence>

            <AnimatePresence>
              {step === 'forgotSent' ? (
                <motion.div
                  key="forgot-sent"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="flex flex-col items-center gap-4 py-2 text-center"
                >
                  <div
                    className="w-14 h-14 rounded-full flex items-center justify-center"
                    style={{ backgroundColor: 'color-mix(in oklab, var(--nav-active-bg) 14%, transparent)', color: 'var(--nav-active-bg)' }}
                  >
                    <Mail size={24} />
                  </div>
                  <p className="text-[13px] text-secondary">
                    Didn't get it? Check your spam folder, or{' '}
                    <button
                      type="button"
                      className="font-semibold underline cursor-pointer"
                      style={{ color: 'var(--text)' }}
                      onClick={() => setForgotStep('email')}
                    >
                      try again
                    </button>
                    .
                  </p>
                </motion.div>
              ) : null}
            </AnimatePresence>

            <AnimatePresence>
              {step === 'resetPassword' && !resetDone ? (
                <motion.div
                  key="reset-password"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="space-y-4"
                >
                  <div className="space-y-2">
                    <label className="text-xs font-bold uppercase tracking-widest text-secondary ml-1" htmlFor="reset-new-password">
                      New password
                    </label>
                    <div className="relative">
                      <input
                        id="reset-new-password"
                        type={showResetPassword ? 'text' : 'password'}
                        placeholder="••••••••"
                        value={resetNewPassword}
                        onChange={(e) => setResetNewPassword(e.target.value)}
                        className="input-field w-full px-4 sm:px-5 py-3.5 sm:py-4 pr-12 sm:pr-14 text-base sm:text-sm focus:border-primary transition-all duration-300"
                        required
                        autoFocus
                      />
                      <button
                        type="button"
                        onClick={() => setShowResetPassword((p) => !p)}
                        className="absolute right-2.5 sm:right-4 top-1/2 -translate-y-1/2 text-secondary hover:text-primary transition-colors p-2 cursor-pointer min-h-[40px] min-w-[40px] flex items-center justify-center"
                        aria-label={showResetPassword ? 'Hide password' : 'Show password'}
                      >
                        {showResetPassword ? <EyeOff size={18} /> : <Eye size={18} />}
                      </button>
                    </div>
                    <p className="text-[11px] ml-1" style={{ color: resetPasswordError ? 'var(--errorColor)' : 'var(--text-secondary)' }}>
                      {resetPasswordError || passwordHint()}
                    </p>
                  </div>

                  <div className="space-y-2">
                    <label className="text-xs font-bold uppercase tracking-widest text-secondary ml-1" htmlFor="reset-confirm-password">
                      Confirm new password
                    </label>
                    <input
                      id="reset-confirm-password"
                      type={showResetPassword ? 'text' : 'password'}
                      placeholder="••••••••"
                      value={confirmResetPassword}
                      onChange={(e) => setConfirmResetPassword(e.target.value)}
                      className="input-field w-full px-4 sm:px-5 py-3.5 sm:py-4 text-base sm:text-sm focus:border-primary transition-all duration-300"
                      required
                    />
                    {confirmResetPassword && confirmResetPassword !== resetNewPassword ? (
                      <p className="text-[11px] ml-1" style={{ color: 'var(--errorColor)' }}>
                        Passwords don't match.
                      </p>
                    ) : null}
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>

            <AnimatePresence>
              {step === 'resetPassword' && resetDone ? (
                <motion.div
                  key="reset-done"
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  transition={{ duration: 0.18, ease: 'easeOut' }}
                  className="flex flex-col items-center gap-3 py-2 text-center"
                >
                  <div
                    className="w-14 h-14 rounded-full flex items-center justify-center"
                    style={{ backgroundColor: 'color-mix(in oklab, #10b981 16%, transparent)', color: '#10b981' }}
                  >
                    <CheckCircle2 size={26} />
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>

            <motion.div variants={revealItem}>
            {step === 'forgotSent' || (step === 'resetPassword' && resetDone) ? (
              <button
                type="button"
                onClick={backToSignIn}
                className="w-full font-bold py-3.5 sm:py-4 rounded-xl hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center justify-center gap-3 shadow-xl min-h-[48px] cursor-pointer"
                style={{
                  backgroundColor: 'var(--nav-active-bg)',
                  color: 'var(--nav-active-text)',
                  boxShadow: '0 10px 30px color-mix(in oklab, var(--nav-active-bg) 30%, transparent)',
                }}
              >
                <ArrowLeft size={18} />
                Back to sign in
              </button>
            ) : (
              <button
                type="submit"
                disabled={
                  submitting ||
                  (step === 'forceChangePassword' && !canSubmitNewPassword) ||
                  (step === 'forgotEmail' && !forgotEmail.trim()) ||
                  (step === 'resetPassword' && !canSubmitReset)
                }
                className="w-full font-bold py-3.5 sm:py-4 rounded-xl hover:scale-[1.02] active:scale-[0.98] transition-all flex items-center justify-center gap-3 disabled:opacity-70 disabled:cursor-not-allowed shadow-xl min-h-[48px]"
                style={{
                  backgroundColor: 'var(--nav-active-bg)',
                  color: 'var(--nav-active-text)',
                  boxShadow: '0 10px 30px color-mix(in oklab, var(--nav-active-bg) 30%, transparent)',
                }}
              >
                {submitting ? (
                  <div
                    className="w-5 h-5 border-2 rounded-full animate-spin"
                    style={{
                      borderColor: 'color-mix(in oklab, var(--nav-active-text) 35%, transparent)',
                      borderTopColor: 'var(--nav-active-text)',
                    }}
                  />
                ) : (
                  <>
                    {step === 'enroll' ? (
                      <>
                        <Smartphone size={18} />
                        Verify &amp; finish setup
                      </>
                    ) : step === 'mfa' ? (
                      <>
                        Verify &amp; continue
                        <ArrowRight size={18} />
                      </>
                    ) : step === 'forceChangePassword' ? (
                      <>
                        <KeyRound size={18} />
                        Set password &amp; continue
                      </>
                    ) : step === 'forgotEmail' ? (
                      <>
                        <Mail size={18} />
                        Send reset link
                      </>
                    ) : step === 'resetPassword' ? (
                      <>
                        <KeyRound size={18} />
                        Reset password
                      </>
                    ) : (
                      <>
                        Sign in
                        <ArrowRight size={18} />
                      </>
                    )}
                  </>
                )}
              </button>
            )}
            </motion.div>

            <motion.div variants={revealItem} className="min-h-5" role="status" aria-live="polite">
              {message.text && message.type !== 'muted' ? (
                // Errors and confirmations in a tinted box with an icon —
                // plain colored text was too faint on the photo background.
                <div
                  className="flex items-start gap-2.5 rounded-xl border px-3.5 py-3 text-[13px] leading-snug"
                  style={{
                    borderColor: message.type === 'error' ? 'rgba(248,113,113,.6)' : 'rgba(52,211,153,.6)',
                    backgroundColor: message.type === 'error' ? 'rgba(239,68,68,.2)' : 'rgba(16,185,129,.2)',
                    color: 'var(--text)',
                  }}
                >
                  <span className="mt-px shrink-0" style={{ color: message.type === 'error' ? '#f87171' : '#34d399' }}>
                    {message.type === 'error' ? <AlertTriangle size={15} /> : <CheckCircle2 size={15} />}
                  </span>
                  <span className="min-w-0 break-words">{message.text}</span>
                </div>
              ) : (
                <span className="text-xs" style={{ color: messageColor }}>
                  {message.text}
                </span>
              )}
            </motion.div>
          </motion.form>

          <motion.div variants={revealItem}>
            <p className="mt-8 sm:mt-12 text-center text-[10px] uppercase tracking-[0.2em] text-secondary opacity-60">
              Protected by HTTP-only cookies
            </p>
          </motion.div>
        </motion.div>

        <div className="w-full mt-8 sm:mt-10 flex justify-center gap-5 sm:gap-8 text-[9px] sm:text-[10px] uppercase tracking-[0.16em] sm:tracking-widest text-secondary opacity-50 xl:hidden">
          <FooterLink href={brand.privacy_url} fallbackHref="/privacy" label="Privacy" onMissing={() => setMessage({ type: 'muted', text: 'Privacy policy not configured.' })} />
          <FooterLink href={brand.terms_url} label="Terms" onMissing={() => setMessage({ type: 'muted', text: 'Terms not configured.' })} />
          <button
            type="button"
            className="hover:opacity-80"
            onClick={() => {
              const contact = [brand.support_email, brand.support_phone].filter(Boolean).join(' · ');
              setMessage({ type: 'muted', text: contact ? `Support: ${contact}` : 'Support not configured.' });
            }}
          >
            Support
          </button>
        </div>
      </div>
      </div>
    </div>
    </>
  );
}
