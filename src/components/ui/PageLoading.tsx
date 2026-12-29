import { useEffect } from 'react';
import { startLoading, stopLoading } from '../../lib/loadingBar';

/** Shown while a page's JS chunk (or the role's menu access) is loading: only
 * the top loading bar, no skeleton. The page shows its own skeleton while its
 * data loads, so one here too would give two in a row with different shapes. */
export function PageLoading() {
  useEffect(() => {
    startLoading();
    return stopLoading;
  }, []);
  return null;
}
