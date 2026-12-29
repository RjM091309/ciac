import React from 'react';

/**
 * A navigation row. With `href` it is a real link, so the browser offers
 * "Open link in new tab" (right-click, Ctrl/Cmd+click, middle-click); a plain
 * click still switches pages in place through `onActivate`. Without `href`
 * (a dropdown toggle, an action) it is a button.
 */
export function NavItem({
  href,
  onActivate,
  children,
  ...rest
}: {
  href?: string;
  onActivate: () => void;
  children: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, 'onClick'>) {
  if (!href) {
    return (
      <button type="button" onClick={onActivate} {...rest}>
        {children}
      </button>
    );
  }
  return (
    <a
      href={href}
      onClick={(e) => {
        // Modified clicks are the browser's: new tab, new window, download.
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        onActivate();
      }}
      {...rest}
    >
      {children}
    </a>
  );
}
