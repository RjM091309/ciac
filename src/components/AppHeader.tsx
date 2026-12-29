import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  ChevronRight,
  ClipboardList,
  FileCheck,
  FileSignature,
  FileText,
  KeyRound,
  LogOut,
  Moon,
  Search,
  Settings,
  ShieldCheck,
  SunMedium,
  UserRound,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { ChangePasswordModal } from './ChangePasswordModal';
import { ConfirmModal } from './ui/ConfirmModal';
import { cn } from '../lib/utils';
import {
  countUnread,
  filterNotificationsForUser,
  filterNotificationsByState,
  getNotificationCounts,
  NotificationFilter,
  NotificationItem,
  Role,
} from '../lib/notifications';
import {
  clearAllNotificationsRequest,
  deleteNotificationRequest,
  fetchNotificationsList,
  formatNotificationTime,
  getNotificationCategoryLabel,
  markAllNotificationsReadRequest,
  markNotificationReadRequest,
} from '../lib/notificationClient';
import { NOTIFICATIONS_REFRESH_EVENT, requestNotificationsRefresh } from '../lib/notificationRefresh';
import { announceLiveData } from '../lib/liveData';
import { requestPermissionsRefresh } from '../lib/permissionsRefresh';
import { roleDisplayName } from '../lib/roleDisplay';
import { SESSION_ENDED_EVENT } from '../lib/idleSession';
import { useMyProfile } from '../lib/myProfile';
import { loadSiteSettings, resolveLogo, useSiteSettings } from '../lib/siteSettings';
import { UserAvatar } from './ui/UserAvatar';
import { toast } from 'sonner';

type SearchResult = {
  id: number;
  application_no: string;
  application_type: string;
  is_renewal: boolean;
  status: string;
  proponent_id: number | null;
  proponent_name: string | null;
  proponent_ref_no: string | null;
  target_path: string;
};

/** Icon per kind of notification, tinted with the shared tone colors. */
function getNotificationTypeMeta(item: NotificationItem): { Icon: LucideIcon; tone: string } {
  switch (item.category) {
    case 'requirement':
      return { Icon: ClipboardList, tone: 'var(--tone-amber)' };
    case 'document':
      return { Icon: FileText, tone: 'var(--tone-blue)' };
    case 'inspection':
      return { Icon: Search, tone: 'var(--tone-violet)' };
    case 'compliance':
      return { Icon: ShieldCheck, tone: 'var(--tone-green)' };
    case 'assessment':
      return { Icon: FileCheck, tone: 'var(--tone-amber)' };
    case 'approval':
      return { Icon: FileCheck, tone: 'var(--tone-blue)' };
    case 'contract':
      return { Icon: FileSignature, tone: 'var(--icon-accent)' };
    // Red is for something that actually needs fixing.
    case 'system':
      return { Icon: AlertTriangle, tone: 'var(--tone-red)' };
    case 'application_status':
    default:
      return { Icon: Zap, tone: 'var(--icon-accent)' };
  }
}

/** Header dropdowns (notifications, account menu): the panel pops out of its
 * button from half size with a small bounce, and shrinks back into it on
 * close. It turns opaque early and fades late, so the growing and shrinking
 * is what shows, not a fade. */
const POPOVER_POP = {
  initial: { opacity: 0, scale: 0.5 },
  animate: {
    opacity: 1,
    scale: 1,
    transition: { scale: { type: 'spring', stiffness: 380, damping: 24 }, opacity: { duration: 0.12 } },
  },
  exit: {
    opacity: 0,
    scale: 0.5,
    transition: { duration: 0.2, ease: 'easeIn' },
  },
} as const;
/** The same dropdowns when the user's system asks for reduced motion. */
const POPOVER_FADE = { initial: { opacity: 0 }, animate: { opacity: 1 }, exit: { opacity: 0 } } as const;

export function AppHeader({
  theme,
  onToggleTheme,
  userRole,
  userId,
  backendUrl,
  navigate,
  onLogout,
  onOpenProfile,
}: {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  userRole: Role;
  userId?: number | null;
  backendUrl: string;
  navigate: (to: string, opts?: { replace?: boolean }) => void;
  onLogout: () => void;
  /** Staff: opens the My Profile panel. Locators leave it unset and keep
   * "Settings", which goes to their business profile page. */
  onOpenProfile?: () => void;
}) {
  const site = useSiteSettings();
  const headerLogo = resolveLogo(site.assets.header_logo, true);
  const [currentUser, setCurrentUser] = useState<{ username: string; role: string } | null>(null);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notificationOpen, setNotificationOpen] = useState(false);
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    let cancelled = false;
    const base = String(backendUrl || '').replace(/\/+$/, '');
    (async () => {
      try {
        let res = await fetch(`${base}/api/auth/check`, { credentials: 'include' });
        if (!res.ok) res = await fetch('/api/auth/check', { credentials: 'include' });
        const json = await res.json().catch(() => ({} as any));
        if (cancelled) return;
        if (json?.authenticated && json?.user) {
          setCurrentUser({
            username: String(json.user.username || ''),
            role: String(json.user.role || ''),
          });
        }
      } catch {
        /* leave as null */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [backendUrl]);

  const displayName = currentUser?.username || '';
  // roleDisplayName renders PROPONENT as "Locator" everywhere else in the
  // UI — the stored role name's casing isn't guaranteed (seeded as
  // lowercase 'proponent', but c_roles.js's SYSTEM_ROLE_NAMES and existing
  // callers all compare case-insensitively), so match it the same way
  // rather than a literal === 'proponent' that only catches one casing.
  // Lowercased before render so the `capitalize` class below title-cases it
  // consistently with every other role's badge, regardless of roleDisplayName
  // forcing "LOCATOR" (all caps) or the raw stored name's own casing.
  const displayRole = currentUser?.role ? roleDisplayName(currentUser.role).toLowerCase() : undefined;
  // Photo for the account pill; falls back to the username's initials.
  const myProfile = useMyProfile(Boolean(currentUser));
  const [notificationFilter, setNotificationFilter] = useState<NotificationFilter>('all');
  const notificationWrapRef = useRef<HTMLDivElement | null>(null);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  // Global "jump to" search — staff only (a Locator has just their own
  // handful of applications, already in their own self-service list, so
  // there's nothing cross-module for them to search). Results are already
  // scoped server-side to whichever queues the caller's role can open (see
  // c_search.js), so every result here is guaranteed clickable.
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchLoading, setSearchLoading] = useState(false);
  const [searchExpanded, setSearchExpanded] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const userMenuWrapRef = useRef<HTMLDivElement | null>(null);
  const [changePasswordOpen, setChangePasswordOpen] = useState(false);
  const latestLoadIdRef = useRef(0);
  // Locator-triggered notifications get a toast that stays open until the
  // officer/admin dismisses it, instead of sonner's default auto-dismiss.
  // Maps notification id -> live sonner toast id, so a dismiss (individual
  // or "Clear all") can be reconciled back to state, and so a 15s poll
  // doesn't stack a duplicate toast for one that's already showing.
  const openLocatorToastIdsRef = useRef<Map<string, string | number>>(new Map());
  // Toasts the user closed (X) this page session — not re-popped by the poll.
  const dismissedToastIdsRef = useRef<Set<string>>(new Set());
  // sonner keeps an updated-in-place toast (same id) pinned at its ORIGINAL
  // array position rather than moving it to the front — so the "Clear all"
  // summary would visually "climb" up the stack as toasts around it got
  // closed instead of staying anchored at the bottom/front. Tracking its
  // current id lets syncLocatorEventsClearAllToast dismiss the old instance
  // and re-create a fresh one (a new id always lands at the front) instead
  // of updating in place.
  const clearAllToastIdRef = useRef<string | number | null>(null);

  const visibleNotifications = useMemo(
    () => filterNotificationsForUser(notifications, { role: userRole, userId }),
    [notifications, userRole, userId]
  );
  const notificationCounts = useMemo(() => getNotificationCounts(visibleNotifications), [visibleNotifications]);
  const displayedNotifications = useMemo(
    () => filterNotificationsByState(visibleNotifications, notificationFilter),
    [visibleNotifications, notificationFilter]
  );
  const unreadCount = useMemo(() => countUnread(visibleNotifications), [visibleNotifications]);

  /** Reconciles the "N locator updates" pinned toast to how many
   * individually-dismissible ones are still open — one alone doesn't need a
   * summary, but from two onward a single "Clear all" beats closing each by
   * hand. */
  function syncLocatorEventsClearAllToast() {
    if (clearAllToastIdRef.current !== null) {
      toast.dismiss(clearAllToastIdRef.current);
      clearAllToastIdRef.current = null;
    }
    const count = openLocatorToastIdsRef.current.size;
    if (count < 2) return;
    clearAllToastIdRef.current = toast(`${count} updates waiting`, {
      duration: Infinity,
      closeButton: true,
      toasterId: 'locator-events',
      action: {
        label: 'Clear all',
        onClick: () => {
          // Mark the underlying notifications read, not just dismiss the
          // toast widgets — otherwise they're still unread server-side and
          // loadNotifications() re-toasts every one of them on the very
          // next refresh/poll. Closing one toast at a time (X) deliberately
          // skips this — see dismissLocatorEventToast — so that stays a
          // "not dealt with yet" reminder that survives a refresh; "Clear
          // all" is the explicit bulk acknowledgment.
          openLocatorToastIdsRef.current.forEach((toastId, notificationId) => {
            toast.dismiss(toastId);
            markOneAsRead(notificationId);
          });
          openLocatorToastIdsRef.current.clear();
          if (clearAllToastIdRef.current !== null) {
            toast.dismiss(clearAllToastIdRef.current);
            clearAllToastIdRef.current = null;
          }
        },
      },
    });
  }

  function dismissLocatorEventToast(notificationId: string) {
    openLocatorToastIdsRef.current.delete(notificationId);
    // Closed by hand: don't pop it again on the 15s poll — a still-unread
    // workflow notification comes back only on the next page load.
    dismissedToastIdsRef.current.add(notificationId);
    syncLocatorEventsClearAllToast();
  }

  const loadNotifications = useCallback(async () => {
    const loadId = ++latestLoadIdRef.current;
    const nextNotifications = await fetchNotificationsList({
      backendUrl,
      userRole,
      userId,
      limit: 50,
    });
    if (loadId !== latestLoadIdRef.current) return;
    setNotifications(nextNotifications);

    // Officer/admin only — a locator shouldn't get a "locator did something"
    // toast about their own action.
    if (userRole === 'proponent') return;

    // Deliberately re-toasts still-unread items on every load, including a
    // fresh page load/refresh — not just newly-arrived ones. The toast
    // itself is ephemeral (gone the instant the page reloads, same as any
    // toast library), but the "stays until the officer deals with it"
    // requirement is about the underlying notification, not the toast
    // widget — so a refresh must bring it back rather than silently
    // dropping the reminder. Dedup is against "already showing a toast for
    // this id right now" (openLocatorToastIdsRef), not "have we ever shown
    // it before" — that's what stops every 15s poll from stacking a
    // duplicate for the same still-open toast.
    for (const item of nextNotifications) {
      // Persistent toast covers two handoffs: a locator submitting/reuploading
      // something (actorRole 'proponent'), and Assessment endorsing an
      // application to the Approval Queue (eventType 'approval_ready' —
      // deliberately its own event, distinct from the generic 'approval'
      // events the Approval module fires for its own in-workflow activity,
      // so this toast never fires for anything besides that one handoff).
      // Also a Level 1 assigning an application to this Level 2 evaluator
      // ('assessment_assigned', sent only to that evaluator).
      const isPersistentToastEvent =
        item.actorRole === 'proponent' ||
        item.eventType === 'approval_ready' ||
        item.eventType === 'assessment_assigned' ||
        item.eventType === 'locator_assigned' ||
        // BDO Level 1 sent this Level 2 a new proponent to file.
        item.eventType === 'proponent_intake' ||
        // Admin: something broke and needs fixing (server lib/systemAlerts.js).
        item.eventType === 'system';
      if (!isPersistentToastEvent || item.isRead) continue;
      if (openLocatorToastIdsRef.current.has(item.id)) continue;
      if (dismissedToastIdsRef.current.has(item.id)) continue;

      const toastId = toast(item.title, {
        description: item.message,
        duration: Infinity,
        closeButton: true,
        toasterId: 'locator-events',
        action:
          item.targetPath && (item.applicationId || item.eventType === 'proponent_intake')
            ? { label: 'View', onClick: () => handleNotificationClick(item) }
            : undefined,
        onDismiss: () => {
          dismissLocatorEventToast(item.id);
          // A system alert has nothing to act on in a page — closing it is
          // the acknowledgment, so it's marked read and stays gone.
          if (item.eventType === 'system') markOneAsRead(item.id);
        },
      });
      openLocatorToastIdsRef.current.set(item.id, toastId);
    }
    syncLocatorEventsClearAllToast();
  }, [backendUrl, userRole, userId]);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  useEffect(() => {
    if (!notificationOpen) return;
    loadNotifications();
  }, [notificationOpen, loadNotifications]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      loadNotifications();
    }, 15000);
    return () => window.clearInterval(timer);
  }, [loadNotifications]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof EventSource === 'undefined') return;
    const source = new EventSource('/api/notifications/stream', { withCredentials: true });
    const onNotification = () => {
      requestNotificationsRefresh();
      // Open queues/lists/dashboards re-fetch quietly (lib/liveData.ts).
      announceLiveData();
    };
    const onPermissions = () => {
      requestPermissionsRefresh();
    };
    // An admin saved Portal Settings: re-fetch names, images, rules, banner.
    const onSiteSettings = () => {
      void loadSiteSettings();
    };
    // A newer sign-in of this account replaced this session — useIdleSession
    // confirms with the server and signs this page out.
    const onSessionEnded = () => {
      source.close();
      window.dispatchEvent(new CustomEvent(SESSION_ENDED_EVENT));
    };
    source.addEventListener('notification', onNotification);
    source.addEventListener('connected', onNotification);
    source.addEventListener('permissions', onPermissions);
    source.addEventListener('site-settings', onSiteSettings);
    source.addEventListener('session-ended', onSessionEnded);
    return () => {
      source.removeEventListener('notification', onNotification);
      source.removeEventListener('connected', onNotification);
      source.removeEventListener('permissions', onPermissions);
      source.removeEventListener('site-settings', onSiteSettings);
      source.removeEventListener('session-ended', onSessionEnded);
      source.close();
    };
  }, []);

  useEffect(() => {
    function onNotificationsRefresh() {
      loadNotifications();
    }

    function onWindowFocus() {
      loadNotifications();
    }

    function onVisibilityChange() {
      if (document.visibilityState === 'visible') {
        loadNotifications();
      }
    }

    window.addEventListener(NOTIFICATIONS_REFRESH_EVENT, onNotificationsRefresh);
    window.addEventListener('focus', onWindowFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      window.removeEventListener(NOTIFICATIONS_REFRESH_EVENT, onNotificationsRefresh);
      window.removeEventListener('focus', onWindowFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [loadNotifications]);

  useEffect(() => {
    function onDocumentClick(event: MouseEvent) {
      if (notificationWrapRef.current && !notificationWrapRef.current.contains(event.target as Node)) {
        setNotificationOpen(false);
      }
      if (userMenuWrapRef.current && !userMenuWrapRef.current.contains(event.target as Node)) {
        setUserMenuOpen(false);
      }
      if (searchWrapRef.current && !searchWrapRef.current.contains(event.target as Node)) {
        setSearchOpen(false);
        setSearchExpanded(false);
      }
    }
    function onEsc(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setNotificationOpen(false);
        setUserMenuOpen(false);
        setSearchOpen(false);
        setSearchExpanded(false);
      }
    }
    document.addEventListener('mousedown', onDocumentClick);
    document.addEventListener('keydown', onEsc);
    return () => {
      document.removeEventListener('mousedown', onDocumentClick);
      document.removeEventListener('keydown', onEsc);
    };
  }, []);

  // Ctrl/Cmd+K expands and focuses the search box from anywhere, matching the
  // shortcut hint shown inside it.
  useEffect(() => {
    if (userRole === 'proponent') return;
    function onKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchExpanded(true);
        // Already expanded: the effect below won't re-run, so focus here too.
        searchInputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [userRole]);

  useEffect(() => {
    if (userRole === 'proponent') return;
    const term = searchQuery.trim();
    if (term.length < 2) {
      setSearchResults([]);
      setSearchLoading(false);
      return;
    }
    setSearchLoading(true);
    const handle = window.setTimeout(async () => {
      try {
        const res = await fetch(`/api/search?q=${encodeURIComponent(term)}`, { credentials: 'include' });
        const json = await res.json().catch(() => ({}));
        setSearchResults(res.ok && Array.isArray(json?.data) ? json.data : []);
      } catch {
        setSearchResults([]);
      } finally {
        setSearchLoading(false);
      }
    }, 300);
    return () => window.clearTimeout(handle);
  }, [searchQuery, userRole]);

  function collapseSearch() {
    setSearchExpanded(false);
    setSearchOpen(false);
  }

  // Focus the input as soon as the search expands, so a click on the icon goes
  // straight to typing; drop focus on collapse so keys don't land in a hidden box.
  useEffect(() => {
    if (searchExpanded) searchInputRef.current?.focus();
    else searchInputRef.current?.blur();
  }, [searchExpanded]);

  function goToSearchResult(result: SearchResult) {
    const query =
      result.target_path === '/applications/proponents' && result.proponent_id
        ? `proponentId=${result.proponent_id}`
        : `applicationId=${result.id}`;
    navigate(`${result.target_path}?${query}`);
    setSearchExpanded(false);
    setSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);
  }

  function markOneAsRead(id: string) {
    setNotifications((prev) => prev.map((item) => (item.id === id ? { ...item, isRead: true } : item)));
    markNotificationReadRequest(backendUrl, id)
      .finally(() => {
        requestNotificationsRefresh();
      })
      .catch(() => {
        // no-op (optimistic UI)
      });
  }

  function markAllAsRead() {
    if (visibleNotifications.length === 0) return;
    setNotifications((prev) =>
      prev.map((item) => {
        const isVisibleForCurrentUser = filterNotificationsForUser([item], {
          role: userRole,
          userId,
        }).length > 0;
        return isVisibleForCurrentUser ? { ...item, isRead: true } : item;
      })
    );
    markAllNotificationsReadRequest(backendUrl)
      .finally(() => {
        requestNotificationsRefresh();
      })
      .catch(() => {
        // no-op (optimistic UI)
      });
  }

  function deleteNotification(id: string) {
    setNotifications((prev) => prev.filter((item) => item.id !== id));
    deleteNotificationRequest(backendUrl, id).catch(() => {
      // no-op (optimistic UI) — a stale row just reappears on the next refresh
    });
  }

  const [confirmClearAllOpen, setConfirmClearAllOpen] = useState(false);
  const [clearingAll, setClearingAll] = useState(false);

  async function clearAllNotifications() {
    setClearingAll(true);
    try {
      const ok = await clearAllNotificationsRequest(backendUrl);
      if (ok) {
        setNotifications((prev) =>
          prev.filter(
            (item) =>
              filterNotificationsForUser([item], { role: userRole, userId }).length === 0
          )
        );
      }
    } finally {
      setClearingAll(false);
      setConfirmClearAllOpen(false);
    }
  }

  function handleNotificationClick(item: NotificationItem) {
    if (item.targetPath && item.eventType === 'proponent_intake') {
      // No application yet — just open New Proponent.
      if (!item.isRead) markOneAsRead(item.id);
      navigate(item.targetPath);
      setNotificationOpen(false);
      return;
    }
    if (!item.targetPath || !item.applicationId) return;
    if (!item.isRead) markOneAsRead(item.id);
    const requirementParam = item.requirementId ? `&requirementId=${item.requirementId}` : '';
    navigate(
      `${item.targetPath}?applicationId=${item.applicationId}${requirementParam}&notificationId=${encodeURIComponent(item.id)}&focus=${Date.now()}`
    );
    setNotificationOpen(false);
  }

  return (
    <header className="relative z-40 shrink-0 px-2 sm:px-3 md:px-4 pt-[max(0.5rem,env(safe-area-inset-top))] sm:pt-[max(0.625rem,env(safe-area-inset-top))] md:pt-[max(0.75rem,env(safe-area-inset-top))] mb-2">
      <div
        className="brand-bar relative min-h-11 sm:min-h-12 md:min-h-14 rounded-2xl backdrop-blur-xl px-2.5 sm:px-3 md:px-5 flex items-center justify-between gap-1.5 sm:gap-2 md:gap-3 flex-nowrap"
        style={{
          backgroundColor: 'color-mix(in oklab, var(--surface) 65%, transparent)',
          boxShadow: 'var(--panel-shadow)',
        }}
      >
        {/* Left: hamburger + logo */}
        <div className="flex items-center gap-1.5 sm:gap-2 md:gap-3 min-w-0 shrink">
          {headerLogo.src ? (
            <img
              src={headerLogo.src}
              alt={site.branding.org_short_name}
              className="h-7 w-auto max-w-[5.5rem] sm:max-w-[8rem] object-contain shrink-0 select-none"
              // The bar is dark in both themes (navy / black), so always the dark-background logo;
              // uploads follow Portal Settings' "Invert in dark mode" (resolveLogo).
              style={headerLogo.invert ? { filter: 'invert(1)' } : undefined}
              draggable={false}
            />
          ) : null}
          <span className="text-[11px] sm:text-sm font-bold tracking-tight text-[var(--text)] truncate max-w-[4.25rem] sm:max-w-[14rem]">
            {site.branding.portal_name}
          </span>
        </div>

        {/* Right: search (desktop) + actions + profile */}
        <div className="flex items-center gap-1 sm:gap-2 md:gap-2.5 flex-shrink min-w-0">
          {userRole === 'proponent' ? null : (
            <button
              type="button"
              aria-label="Search"
              onClick={() => setSearchExpanded(true)}
              className="sm:hidden h-9 w-9 inline-flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text)] transition-colors shrink-0 cursor-pointer"
              style={{
                backgroundColor: 'color-mix(in oklab, var(--control-bg) 88%, transparent)',
              }}
            >
              <Search size={16} />
            </button>
          )}

          {userRole === 'proponent' ? null : (
            <div
              ref={searchWrapRef}
              // Mobile (< sm): hidden until the search icon is tapped, then
              // overlays the whole header bar. sm+: a round icon that widens
              // into the search box when clicked (or Ctrl+K).
              onBlur={(e) => {
                // Tabbing out collapses it; a null target is a click or window switch.
                if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget as Node)) collapseSearch();
              }}
              className={cn(
                searchExpanded
                  ? 'absolute inset-0 z-10 flex items-center gap-2 px-2.5 rounded-2xl bg-[var(--surface)] max-sm:animate-[search-reveal_250ms_ease-out] motion-reduce:animate-none'
                  : 'hidden',
                'sm:relative sm:inset-auto sm:z-auto sm:block sm:px-0 sm:rounded-none sm:bg-transparent sm:shrink-0 sm:transition-[width] sm:duration-300 sm:ease-out motion-reduce:transition-none',
                searchExpanded ? 'sm:w-36 md:w-44 lg:w-64 xl:w-72' : 'sm:w-9',
              )}
            >
              <div
                className="relative group flex-1 min-w-0 h-9 rounded-full overflow-hidden"
                style={{ backgroundColor: 'color-mix(in oklab, var(--control-bg) 88%, transparent)' }}
              >
              <Search
                className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] group-focus-within:text-[var(--text)] transition-colors pointer-events-none"
                size={16}
              />
              <input
                ref={searchInputRef}
                type="text"
                placeholder="Search application, locator…"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(true);
                }}
                onFocus={() => setSearchOpen(true)}
                tabIndex={searchExpanded ? undefined : -1}
                aria-hidden={!searchExpanded}
                className={cn(
                  'h-9 rounded-full pl-9 pr-4 lg:pr-16 text-xs w-full bg-transparent focus:outline-none focus:ring-1 focus:ring-inset focus:ring-[var(--border)] text-[var(--text)] placeholder:text-[var(--text-muted)] transition-opacity duration-200',
                  !searchExpanded && 'opacity-0 pointer-events-none',
                )}
              />
              <div
                className={cn(
                  'absolute right-2 top-1/2 -translate-y-1/2 hidden lg:flex items-center gap-1 px-2 py-1 rounded-full transition-opacity duration-200',
                  !searchExpanded && 'opacity-0',
                )}
                style={{
                  backgroundColor: 'color-mix(in oklab, var(--surface-hover) 80%, transparent)',
                }}
              >
                <span className="text-[9px] text-[var(--text-muted)] font-bold tracking-tight">
                  Ctrl
                </span>
                <span className="text-[9px] text-[var(--text-muted)] font-bold">K</span>
              </div>
              {!searchExpanded && (
                <button
                  type="button"
                  aria-label="Search"
                  aria-expanded={false}
                  title="Search (Ctrl K)"
                  onClick={() => setSearchExpanded(true)}
                  className="absolute inset-0 rounded-full cursor-pointer"
                />
              )}
              </div>

              <button
                type="button"
                aria-label="Close search"
                onClick={collapseSearch}
                className="sm:hidden h-9 w-9 inline-flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text)] transition-colors shrink-0 cursor-pointer"
              >
                <X size={16} />
              </button>

              {searchOpen && searchQuery.trim().length >= 2 ? (
                <div
                  className="brand-bar-panel absolute left-0 right-0 top-full mt-1.5 rounded-xl border shadow-lg z-50 max-h-80 overflow-y-auto overflow-x-hidden custom-scrollbar"
                  style={{ backgroundColor: 'var(--surface)', borderColor: 'var(--border-subtle)' }}
                >
                  {searchLoading ? (
                    <div className="px-3 py-3 text-[11px] text-secondary">Searching…</div>
                  ) : searchResults.length === 0 ? (
                    <div className="px-3 py-3 text-[11px] text-secondary">No matches.</div>
                  ) : (
                    searchResults.map((r) => {
                      // An approved new application opens as its Registered
                      // Locator record — show the locator's Ref No (LOC-…).
                      const asLocator = r.target_path === '/applications/proponents' && Boolean(r.proponent_ref_no);
                      return (
                      <button
                        key={r.id}
                        onClick={() => goToSearchResult(r)}
                        className="w-full text-left px-3 py-2 text-xs hover:opacity-80 cursor-pointer border-b last:border-b-0"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <div className="font-semibold" style={{ color: 'var(--text)' }}>
                          {asLocator ? r.proponent_ref_no : r.application_no}
                        </div>
                        <div className="text-[10px] text-secondary">
                          {r.proponent_name || 'Unknown locator'} · {asLocator ? 'Registered Locator' : r.status}
                        </div>
                      </button>
                      );
                    })
                  )}
                </div>
              ) : null}
            </div>
          )}

          <button
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            onClick={onToggleTheme}
            className="h-9 w-9 sm:h-9 sm:w-9 inline-flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text)] transition-colors shrink-0 cursor-pointer"
            style={{
              backgroundColor: 'color-mix(in oklab, var(--control-bg) 88%, transparent)',
            }}
          >
            {theme === 'dark' ? <SunMedium size={16} /> : <Moon size={16} />}
          </button>

          <div className="relative shrink-0" ref={notificationWrapRef}>
            <button
              aria-label="Notifications"
              aria-expanded={notificationOpen}
              onClick={() => setNotificationOpen((prev) => !prev)}
              className="h-9 w-9 sm:h-9 sm:w-9 inline-flex items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text)] transition-colors relative shrink-0 cursor-pointer"
              style={{
                backgroundColor: 'color-mix(in oklab, var(--control-bg) 88%, transparent)',
              }}
            >
              <Bell size={16} />
              {unreadCount > 0 && (
                <span className="absolute -top-0.5 -right-0.5 min-w-[17px] h-[17px] px-1 bg-rose-500 rounded-full flex items-center justify-center text-[9px] font-extrabold text-white shadow-[0_6px_14px_rgba(0,0,0,0.35)]">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>

            {/* Pops out of the bell and shrinks back into it (POPOVER_POP), like the account menu. */}
            <AnimatePresence>
            {notificationOpen && (
              <motion.div
                className="brand-bar-panel absolute right-0 mt-2 w-[min(94vw,27rem)] rounded-2xl border z-[120] overflow-hidden"
                {...(reduceMotion ? POPOVER_FADE : POPOVER_POP)}
                style={{
                  transformOrigin: 'calc(100% - 18px) 0%',
                  backgroundColor: 'var(--popover-bg)',
                  borderColor: 'var(--popover-border)',
                  boxShadow: 'var(--popover-shadow)',
                }}
              >
                <div className="flex items-center justify-between gap-3 px-4 pt-3.5 pb-2.5">
                  <span className="text-sm font-bold" style={{ color: 'var(--heading)' }}>
                    Notifications
                  </span>
                  <button
                    type="button"
                    onClick={markAllAsRead}
                    disabled={unreadCount === 0}
                    className="text-xs font-semibold text-[var(--icon-accent)] hover:underline disabled:opacity-40 disabled:no-underline disabled:cursor-not-allowed cursor-pointer"
                  >
                    Mark all as read
                  </button>
                </div>
                <div className="px-4 pb-3">
                  <div className="flex gap-1 rounded-lg p-1" style={{ backgroundColor: 'var(--control-bg)' }}>
                    {([
                      { id: 'all', label: 'All', count: notificationCounts.all },
                      { id: 'unread', label: 'Unread', count: notificationCounts.unread },
                      { id: 'read', label: 'Read', count: notificationCounts.read },
                    ] as const).map((tab) => {
                      const isActive = notificationFilter === tab.id;
                      return (
                        <button
                          key={tab.id}
                          type="button"
                          aria-pressed={isActive}
                          onClick={() => setNotificationFilter(tab.id)}
                          className="flex-1 rounded-lg px-2 py-2 sm:py-1.5 text-xs font-semibold cursor-pointer transition-colors"
                          style={
                            isActive
                              ? { backgroundColor: 'var(--nav-active-bg)', color: 'var(--nav-active-text)' }
                              : { color: 'var(--text-muted)' }
                          }
                        >
                          {tab.label} ({tab.count})
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  className="max-h-[min(65vh,30rem)] overflow-y-auto border-t hover-scrollbar"
                  style={{ borderColor: 'var(--border-subtle)' }}
                >
                  {displayedNotifications.length === 0 ? (
                    <div className="flex flex-col items-center gap-2 px-3 py-12 text-xs text-[var(--text-muted)]">
                      <Bell size={20} aria-hidden />
                      {notificationFilter === 'all'
                        ? 'No notifications for this account.'
                        : `No ${notificationFilter} notifications.`}
                    </div>
                  ) : (
                    <ul>
                      {displayedNotifications.map((item) => {
                        const { Icon, tone } = getNotificationTypeMeta(item);
                        // A system alert opens no page, so its row isn't a button.
                        const Row = item.targetPath ? 'button' : 'div';
                        return (
                          <li
                            key={item.id}
                            className={cn(
                              'group relative border-b last:border-b-0 transition-colors hover:bg-[var(--surface-hover)]',
                              !item.isRead && 'bg-[var(--unread-bg)]'
                            )}
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <Row
                              {...(item.targetPath
                                ? { type: 'button' as const, onClick: () => handleNotificationClick(item) }
                                : {})}
                              className={cn(
                                'flex w-full items-start gap-3 px-4 py-3 text-left',
                                item.targetPath && 'cursor-pointer'
                              )}
                            >
                              <span
                                className="mt-0.5 h-9 w-9 rounded-lg shrink-0 inline-flex items-center justify-center"
                                style={{
                                  backgroundColor: `color-mix(in srgb, ${tone} 12%, transparent)`,
                                  color: tone,
                                }}
                              >
                                <Icon size={17} />
                              </span>
                              <span className="block min-w-0 flex-1">
                                <span className="flex items-start justify-between gap-3">
                                  {/* Wraps (up to 2 lines) instead of truncating, so long titles stay readable. */}
                                  <span
                                    className={cn(
                                      'text-[13px] leading-snug text-[var(--text)] line-clamp-2 break-words',
                                      item.isRead ? 'font-medium' : 'font-bold'
                                    )}
                                  >
                                    {item.title}
                                  </span>
                                  <span className="flex shrink-0 items-center gap-1.5 text-[11px] leading-[1.125rem] text-[var(--text-muted)]">
                                    {formatNotificationTime(item.createdAt)}
                                    {!item.isRead ? (
                                      <span
                                        role="img"
                                        aria-label="Unread"
                                        className="h-2 w-2 rounded-full"
                                        style={{ backgroundColor: 'var(--icon-accent)' }}
                                      />
                                    ) : null}
                                  </span>
                                </span>
                                <span className="mt-0.5 block text-xs leading-relaxed text-[var(--text-secondary)] break-words">
                                  {item.message}
                                </span>
                                {/* Right padding keeps this clear of the two action buttons. */}
                                <span className="mt-1 block pr-16 text-[11px] text-[var(--text-muted)] break-words">
                                  {getNotificationCategoryLabel(item.eventType || item.category)}
                                  {item.applicationNumber ? ` · ${item.applicationNumber}` : ''}
                                </span>
                              </span>
                            </Row>

                            {/* Shown on hover or keyboard focus; always there on touch screens. */}
                            <div className="absolute bottom-2 right-3 flex items-center gap-0.5 transition-opacity [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
                              {!item.isRead ? (
                                <button
                                  type="button"
                                  aria-label="Mark as read"
                                  title="Mark as read"
                                  onClick={() => markOneAsRead(item.id)}
                                  className="h-7 w-7 inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--control-bg-hover)] hover:text-[var(--text)] cursor-pointer"
                                >
                                  <Check size={15} />
                                </button>
                              ) : null}
                              <button
                                type="button"
                                aria-label="Dismiss notification"
                                title="Dismiss"
                                onClick={() => deleteNotification(item.id)}
                                className="h-7 w-7 inline-flex items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--control-bg-hover)] hover:text-[var(--text)] cursor-pointer"
                              >
                                <X size={15} />
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {visibleNotifications.length > 0 ? (
                  <div className="border-t px-4 py-2 text-center" style={{ borderColor: 'var(--border-subtle)' }}>
                    <button
                      type="button"
                      onClick={() => setConfirmClearAllOpen(true)}
                      className="px-2 py-1 text-xs font-semibold text-[var(--errorColor)] hover:underline cursor-pointer"
                    >
                      Clear all
                    </button>
                  </div>
                ) : null}
              </motion.div>
            )}
            </AnimatePresence>
          </div>

          <ConfirmModal
            open={confirmClearAllOpen}
            title="Clear all notifications?"
            description="This permanently removes every notification in this list. This can't be undone."
            confirmText="Clear all"
            danger
            loading={clearingAll}
            onConfirm={clearAllNotifications}
            onCancel={() => setConfirmClearAllOpen(false)}
          />

          <div
            className="h-9 w-px mx-1 shrink-0 hidden md:block"
            aria-hidden
            style={{ backgroundColor: 'var(--border-subtle)' }}
          />

          {/* Desktop/tablet only — on mobile (< md, same as AppLayout's
              MOBILE_BREAKPOINT) My Profile / Settings and Change Password
              live in the mobile menu sheet instead. */}
          <div className="relative shrink-0 hidden md:block" ref={userMenuWrapRef}>
            <button
              aria-label="Account menu"
              aria-expanded={userMenuOpen}
              onClick={() => setUserMenuOpen((prev) => !prev)}
              className="h-9 min-w-[32px] flex items-center gap-1.5 sm:gap-2 pl-1 pr-1.5 sm:pr-2.5 rounded-full cursor-pointer group transition-colors shrink-0 text-[var(--text-muted)] hover:text-[var(--text)]"
              style={{
                backgroundColor: 'color-mix(in oklab, var(--control-bg) 88%, transparent)',
              }}
            >
              <UserAvatar
                version={myProfile?.avatar_version}
                name={displayName}
                className="w-7 h-7 text-[10px] font-bold text-[var(--foreground)]"
                style={{
                  backgroundColor: 'color-mix(in oklab, var(--control-bg) 55%, transparent)',
                }}
              />
              <span className="hidden sm:flex flex-col leading-tight min-w-0">
                <span className="text-xs font-bold truncate max-w-[6rem] md:max-w-[8rem] lg:max-w-[12rem]">
                  {displayName || 'Not signed in'}
                </span>
                {myProfile?.role_label ? (
                  <span className="text-[9px] font-medium text-[var(--text-muted)] truncate">{myProfile.role_label}</span>
                ) : displayRole ? (
                  <span className="text-[9px] font-medium text-[var(--text-muted)] capitalize truncate">
                    {displayRole}
                  </span>
                ) : null}
              </span>
              <ChevronRight
                size={12}
                className={`transition-transform shrink-0 hidden sm:block ${userMenuOpen ? '-rotate-90' : 'rotate-90'}`}
              />
            </button>

            {/* Same iOS-style popover as the "X/Y verified" compliance
                breakdown (AssessmentEvaluation's ComplianceTooltip) — a caret
                pointing at the trigger, a spring pop-in, and hairline-divided
                rows with a tinted glyph per item — but on a solid background. */}
            <AnimatePresence>
              {userMenuOpen && (
                <motion.div
                  className="brand-bar-panel absolute right-0 mt-2.5 w-56 rounded-lg z-[120]"
                  style={{
                    transformOrigin: 'calc(100% - 20px) 0%',
                    backgroundColor: 'var(--popover-bg)',
                    border: '1px solid var(--popover-border)',
                    boxShadow: 'var(--popover-shadow)',
                  }}
                  {...(reduceMotion ? POPOVER_FADE : POPOVER_POP)}
                >
                  <span
                    className="absolute -top-[5px] right-[15px] h-2.5 w-2.5 rotate-45"
                    style={{
                      backgroundColor: 'var(--popover-bg)',
                      borderLeft: '1px solid var(--popover-border)',
                      borderTop: '1px solid var(--popover-border)',
                    }}
                  />
                  <div className="relative py-1.5">
                    {[
                      onOpenProfile
                        ? {
                            key: 'profile',
                            label: 'My Profile',
                            Icon: UserRound,
                            tint: { bg: 'rgba(59,130,246,0.14)', color: '#3b82f6' },
                            onSelect: onOpenProfile,
                          }
                        : {
                            key: 'settings',
                            label: 'Settings',
                            Icon: Settings,
                            tint: { bg: 'rgba(59,130,246,0.14)', color: '#3b82f6' },
                            onSelect: () => navigate('/me/profile'),
                          },
                      {
                        key: 'password',
                        label: 'Change Password',
                        Icon: KeyRound,
                        tint: { bg: 'rgba(245,158,11,0.16)', color: '#f59e0b' },
                        onSelect: () => setChangePasswordOpen(true),
                      },
                      {
                        key: 'logout',
                        label: 'Logout',
                        Icon: LogOut,
                        tint: { bg: 'rgba(239,68,68,0.14)', color: '#ef4444' },
                        onSelect: onLogout,
                        danger: true,
                      },
                    ].map((item, idx, items) => (
                      <button
                        key={item.key}
                        onClick={() => {
                          setUserMenuOpen(false);
                          item.onSelect();
                        }}
                        className={cn(
                          'group/item w-full h-[42px] flex items-center gap-2.5 px-3.5 text-left cursor-pointer transition-colors hover:bg-[var(--hover-bg)]',
                          idx !== items.length - 1 && 'border-b'
                        )}
                        style={{ borderColor: 'color-mix(in oklab, var(--border) 45%, transparent)' }}
                      >
                        <span
                          className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full"
                          style={{ backgroundColor: item.tint.bg, color: item.tint.color }}
                        >
                          <item.Icon size={13} strokeWidth={2.5} />
                        </span>
                        <span
                          className="min-w-0 flex-1 truncate text-[12px] font-medium"
                          style={{ color: 'danger' in item && item.danger ? '#ef4444' : 'var(--text)' }}
                        >
                          {item.label}
                        </span>
                        <ChevronRight
                          size={13}
                          className="shrink-0 text-[var(--text-muted)] transition-transform group-hover/item:translate-x-0.5"
                        />
                      </button>
                    ))}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </div>

      <ChangePasswordModal open={changePasswordOpen} onClose={() => setChangePasswordOpen(false)} />
    </header>
  );
}

