import React from 'react';
import { useSiteSettings } from '../lib/siteSettings';

// Hover text on the version badge: tells which build a server is running.
const BUILT_AT = new Date(__BUILD_TIME__).toLocaleString('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'Asia/Manila',
});

export function AppFooter() {
  const year = new Date().getFullYear();
  const { branding } = useSiteSettings();

  return (
    <footer className="hidden sm:block shrink-0 mt-6 text-[11px] text-secondary">
      <div
        className="w-full rounded-2xl px-5 py-3 backdrop-blur-xl"
        style={{
          backgroundColor: 'color-mix(in oklab, var(--surface) 85%, transparent)',
          boxShadow: 'var(--panel-shadow)',
        }}
      >
        <div className="flex items-center justify-between gap-4">
          <span>
            © {year} {branding.org_name}.{branding.footer_text ? ` ${branding.footer_text}` : ''}
          </span>

          <div
            title={`Built ${BUILT_AT}`}
            className="h-7 px-3 rounded-full text-[10px] font-bold tracking-wide inline-flex items-center shrink-0 shimmer-badge"
            style={{
              backgroundColor: 'var(--badge-bg)',
              color: 'var(--nav-active-text)',
              boxShadow: 'none',
            }}
          >
            {branding.portal_name} Ver.{__APP_VERSION__}
          </div>
        </div>
      </div>
    </footer>
  );
}

