import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Dashboard, type AdminDashboardData } from './Dashboard';
import { OfficerDashboard, type OfficerDashboardData } from './OfficerDashboard';
import { ProponentDashboard, type ProponentDashboardData } from './ProponentDashboard';
import { PERMISSIONS_REFRESH_EVENT } from '../../lib/permissionsRefresh';
import { useLiveRefresh } from '../../lib/liveData';
import { useControlPanelAccess } from '../../context/ControlPanelAccessContext';
import { DashboardSkeleton } from '../ui/PortalSkeletons';

type Navigate = (to: string, opts?: { replace?: boolean }) => void;

type DashboardState =
  | { status: 'loading' }
  | { status: 'admin'; data: AdminDashboardData | null }
  | { status: 'officer'; data: OfficerDashboardData }
  | { status: 'proponent'; data: ProponentDashboardData };

// DBM-01: refetch on an interval so totals/status counts stay close to
// live without the user having to manually reload the page.
const POLL_INTERVAL_MS = 30_000;

export function RoleDashboard({ navigate }: { navigate: Navigate }) {
  const [state, setState] = useState<DashboardState>({ status: 'loading' });
  const { ready: accessReady } = useControlPanelAccess();
  const firstLoad = useRef(true);
  // Live: re-fetch the dashboard quietly (load() never shows a spinner after the first time).
  useLiveRefresh(() => load());

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/dashboard/me', { credentials: 'include' });
      const json = await res.json().catch(() => ({}));
      const role = String(json?.role || '').toLowerCase();
      if (role === 'officer') {
        setState({ status: 'officer', data: json?.data });
        return;
      }
      if (role === 'proponent') {
        setState({ status: 'proponent', data: json?.data });
        return;
      }
      setState({ status: 'admin', data: json?.data ?? null });
    } catch {
      if (firstLoad.current) setState({ status: 'admin', data: null });
    } finally {
      firstLoad.current = false;
    }
  }, []);

  useEffect(() => {
    load();
    const id = window.setInterval(load, POLL_INTERVAL_MS);
    // The staff dashboard's widgets are decided server-side, so an admin's
    // Control Panel save (pushed live as a "permissions" event) re-fetches
    // right away instead of waiting for the next poll.
    window.addEventListener(PERMISSIONS_REFRESH_EVENT, load);
    return () => {
      window.clearInterval(id);
      window.removeEventListener(PERMISSIONS_REFRESH_EVENT, load);
    };
  }, [load]);

  // The locator dashboard also waits for its widget settings. Waiting here
  // keeps it one skeleton instead of a second one starting over.
  if (state.status === 'loading' || (state.status === 'proponent' && !accessReady)) {
    return <DashboardSkeleton />;
  }

  if (state.status === 'officer') return <OfficerDashboard data={state.data} navigate={navigate} />;
  if (state.status === 'proponent') return <ProponentDashboard data={state.data} onFiled={load} navigate={navigate} />;
  return <Dashboard data={state.data} navigate={navigate} />;
}
