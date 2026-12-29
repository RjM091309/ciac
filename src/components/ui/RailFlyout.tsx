import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/utils';
import { NavItem } from './NavItem';

export type RailFlyoutItem = { key: string; label: string; active?: boolean; onClick: () => void; href?: string };

const EDGE = 8;
const CLOSE_DELAY_MS = 140;

/** Only one flyout shows at a time (e.g. one opened by keyboard, another hovered). */
let closeCurrent: (() => void) | null = null;

/**
 * Wraps one icon of the collapsed sidebar. Hover or keyboard focus shows its
 * name beside it; with `items` it shows a small submenu panel instead, which a
 * click/tap also opens (tablets have no hover). Rendered in a portal because
 * the sidebar clips its overflow. Does nothing while `enabled` is false.
 */
export function RailFlyout({
  enabled,
  label,
  items,
  children,
}: {
  enabled: boolean;
  label: string;
  items?: RailFlyoutItem[];
  children: React.ReactNode;
}) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeTimer = useRef<number | undefined>(undefined);
  const focusFirst = useRef(false);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const hasMenu = Boolean(items?.length);
  const visible = enabled && open;

  const close = useCallback(() => {
    window.clearTimeout(closeTimer.current);
    setOpen(false);
    setPos(null);
  }, []);

  const show = () => {
    if (!enabled) return;
    window.clearTimeout(closeTimer.current);
    if (closeCurrent && closeCurrent !== close) closeCurrent();
    closeCurrent = close;
    setOpen(true);
  };

  const trigger = () => wrapRef.current?.querySelector<HTMLElement>('a, button') ?? null;
  const menuButtons = () =>
    Array.from(panelRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);

  useEffect(() => {
    if (!enabled) close();
  }, [enabled, close]);

  useEffect(
    () => () => {
      window.clearTimeout(closeTimer.current);
      if (closeCurrent === close) closeCurrent = null;
    },
    [close],
  );

  useLayoutEffect(() => {
    if (!visible) return;
    const place = () => {
      const anchor = wrapRef.current?.getBoundingClientRect();
      const panel = panelRef.current;
      if (!anchor || !panel) return;
      const h = panel.offsetHeight;
      const wanted = hasMenu ? anchor.top : anchor.top + (anchor.height - h) / 2;
      setPos({
        left: anchor.right + 18,
        top: Math.max(EDGE, Math.min(wanted, window.innerHeight - h - EDGE)),
      });
    };
    place();
    if (focusFirst.current) {
      focusFirst.current = false;
      menuButtons()[0]?.focus();
    }
    const onOutside = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!wrapRef.current?.contains(t) && !panelRef.current?.contains(t)) close();
    };
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    document.addEventListener('pointerdown', onOutside);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
      document.removeEventListener('pointerdown', onOutside);
    };
  }, [visible, hasMenu, close]);

  const openAndFocusFirst = () => {
    if (visible) menuButtons()[0]?.focus();
    else {
      focusFirst.current = true;
      show();
    }
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!enabled) return;
    if (e.key === 'Escape' && open) {
      if (panelRef.current?.contains(document.activeElement)) trigger()?.focus();
      close();
      return;
    }
    if (!hasMenu) return;
    const buttons = menuButtons();
    const at = buttons.indexOf(document.activeElement as HTMLElement);
    if (at === -1) {
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        openAndFocusFirst();
      }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      buttons[(at + (e.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      trigger()?.focus();
    } else if (e.key === 'Tab') {
      // The panel sits at the end of <body>; carry on from the icon instead.
      trigger()?.focus();
      close();
    }
  };

  return (
    // React events from the portal bubble here too, so moving the pointer or
    // focus from the icon into the panel doesn't count as leaving.
    <div
      ref={wrapRef}
      onPointerEnter={(e) => {
        if (e.pointerType === 'mouse') show();
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== 'mouse') return;
        window.clearTimeout(closeTimer.current);
        closeTimer.current = window.setTimeout(close, CLOSE_DELAY_MS);
      }}
      onFocus={(e) => {
        if ((e.target as HTMLElement).matches(':focus-visible')) show();
      }}
      onBlur={(e) => {
        const to = e.relatedTarget as Node | null;
        if (to && !wrapRef.current?.contains(to) && !panelRef.current?.contains(to)) close();
      }}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if (!enabled || panelRef.current?.contains(e.target as Node)) return;
        if (!hasMenu) close();
        else if (e.detail === 0) openAndFocusFirst(); // Enter / Space
        else show();
      }}
    >
      {children}
      {visible
        ? createPortal(
            <div
              ref={panelRef}
              role={hasMenu ? 'menu' : undefined}
              aria-label={hasMenu ? label : undefined}
              aria-hidden={hasMenu ? undefined : true}
              data-rail-flyout={hasMenu ? 'menu' : 'label'}
              className={cn(
                // No border, by request. The white mix lifts the panel off dark surfaces; on light it stays white.
                'fixed z-[110] bg-[color-mix(in_oklab,var(--surface)_90%,white)]',
                hasMenu
                  ? 'w-56 rounded-xl p-2 max-h-[calc(100vh-16px)] overflow-y-auto custom-scrollbar'
                  : 'rounded-lg px-2.5 py-1.5 text-[12px] font-semibold whitespace-nowrap pointer-events-none',
              )}
              style={{
                left: pos?.left ?? 0,
                top: pos?.top ?? 0,
                // Not `visibility`: a hidden item could not take focus.
                opacity: pos ? 1 : 0,
                color: 'var(--text)',
                boxShadow: '0 10px 24px rgba(0,0,0,0.18)',
              }}
            >
              {hasMenu ? (
                <>
                  <p className="px-2.5 pt-1 pb-2 text-[10px] font-bold text-secondary uppercase tracking-widest">{label}</p>
                  {items!.map((item) => (
                    <NavItem
                      key={item.key}
                      href={item.href}
                      role="menuitem"
                      aria-current={item.active ? 'page' : undefined}
                      onActivate={() => {
                        close();
                        item.onClick();
                      }}
                      className={cn(
                        'block w-full text-left px-2.5 py-2 rounded-lg text-[12.5px] leading-snug transition-colors cursor-pointer focus-visible:outline-2 focus-visible:-outline-offset-2',
                        item.active
                          ? 'focus-visible:outline-[var(--side-active-text)] font-semibold text-[var(--side-active-text)]'
                          : 'focus-visible:outline-[var(--side-sub-active-text)] text-secondary hover:text-[var(--text)] hover:bg-[var(--selected-bg)]',
                      )}
                      style={item.active ? { backgroundColor: 'var(--side-active-bg)' } : undefined}
                    >
                      {item.label}
                    </NavItem>
                  ))}
                </>
              ) : (
                label
              )}
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
