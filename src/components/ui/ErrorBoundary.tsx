import React from 'react';
import { AlertTriangle, RotateCw } from 'lucide-react';

/** A lazy page chunk that failed to download (network blip, or a deploy
 * removed an old hashed file). Reloading fetches the current build. */
export function isChunkLoadError(error: unknown): boolean {
  const text = String((error as { message?: string })?.message ?? error ?? '');
  return /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|ChunkLoadError|Unable to preload CSS/i.test(
    text
  );
}

const RELOAD_KEY = 'ciac:chunk-reload-at';

/** Reloads the page once for a chunk error. Returns false (no reload) when it
 * already reloaded in the last 30 s, so a server that's really down shows the
 * error screen instead of reloading forever. */
export function reloadForChunkError(): boolean {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (Date.now() - last < 30_000) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // sessionStorage unavailable: reload anyway (worst case one extra reload).
  }
  window.location.reload();
  return true;
}

interface Props {
  children: React.ReactNode;
  /** Changing it clears the error, e.g. the current page, so moving to
   * another page from the sidebar recovers without a reload. */
  resetKey?: unknown;
  /** Full screen (root) instead of inside the page area. */
  fullScreen?: boolean;
}

interface State {
  error: Error | null;
}

/** Catches a render error (or a failed lazy page) so the user gets a message
 * and a Reload button instead of a blank white screen. */
export class ErrorBoundary extends React.Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('Page crashed:', error, info.componentStack);
    if (isChunkLoadError(error)) reloadForChunkError();
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const chunk = isChunkLoadError(error);
    return (
      <div
        role="alert"
        className={`flex flex-col items-center justify-center px-4 text-center ${
          this.props.fullScreen ? 'min-h-screen' : 'py-20'
        }`}
        style={{ color: 'var(--text)' }}
      >
        <div
          className="mb-4 flex h-16 w-16 items-center justify-center rounded-full"
          style={{ backgroundColor: 'var(--selected-bg)', color: 'var(--text-muted)' }}
        >
          <AlertTriangle size={36} className="opacity-70" />
        </div>
        <h3 className="text-[15px] font-bold">
          {chunk ? "This page couldn't load" : 'Something went wrong on this page'}
        </h3>
        <p className="mt-1.5 max-w-[340px] text-xs" style={{ color: 'var(--text-secondary)' }}>
          {chunk
            ? 'The connection dropped or the system was just updated. Reload to get the latest version.'
            : 'Your saved work is safe. Reload the page, or open another page from the menu. If it keeps happening, tell your administrator.'}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-5 inline-flex items-center gap-2 rounded-lg border px-4 py-2 text-[13px] font-semibold transition-colors hover:bg-[var(--selected-bg)]"
          style={{ borderColor: 'var(--text-muted)', color: 'var(--text)' }}
        >
          <RotateCw size={15} />
          Reload
        </button>
      </div>
    );
  }
}
