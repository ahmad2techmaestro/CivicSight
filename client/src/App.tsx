import type React from "react";
import { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAuth, hasPerm } from './store/auth';
import { authApi } from './lib/api';
import AppLayout from './layouts/AppLayout';
import AuthPage from './pages/Auth';
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Admin = lazy(() => import('./pages/Admin'));
const MapPage = lazy(() => import('./pages/MapPage'));
const Twin = lazy(() => import('./pages/Twin'));
const Infrastructure = lazy(() => import('./pages/Infrastructure'));
const Incidents = lazy(() => import('./pages/Incidents'));
const Detection = lazy(() => import('./pages/Detection'));
const Predictive = lazy(() => import('./pages/Predictive'));
const Agents = lazy(() => import('./pages/Agents'));
const Reports = lazy(() => import('./pages/Reports'));
const Research = lazy(() => import('./pages/Research'));
const Analytics = lazy(() => import('./pages/Analytics'));
const ReviewQueue = lazy(() => import('./pages/ReviewQueue'));
const Assistant = lazy(() => import('./pages/Assistant'));
const Departments = lazy(() => import('./pages/Departments'));
const Live = lazy(() => import('./pages/Live'));
const Notifications = lazy(() => import('./pages/Notifications'));
const Maintenance = lazy(() => import('./pages/Maintenance'));
const Sla = lazy(() => import('./pages/Sla'));
const Emergency = lazy(() => import('./pages/Emergency'));
const Devices = lazy(() => import('./pages/Devices'));
const Audit = lazy(() => import('./pages/Audit'));
const PublicLayout = lazy(() => import('./pages/public/PublicLayout'));
const Report = lazy(() => import('./pages/public/Report'));
const Track = lazy(() => import('./pages/public/Track'));
import ComingSoon from './pages/ComingSoon';
import { NAV, CURRENT_PHASE } from './lib/nav';

const qc = new QueryClient({ defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } } });

function Protected({ children }: { children: React.ReactElement }) {
  const { user, ready } = useAuth(); const loc = useLocation();
  if (!ready) return <div className="app-bg grid min-h-screen place-items-center muted text-sm">Restoring session…</div>;
  return user ? children : <Navigate to="/login" state={{ from: loc.pathname }} replace />;
}

export default function App() {
  const setReady = useAuth((s) => s.setReady);
  useEffect(() => { authApi.restore().finally(setReady); }, [setReady]);
  return (
    <QueryClientProvider client={qc}><BrowserRouter><Routes>
      <Route element={<Suspense fallback={<div className="app-bg min-h-screen" />}><PublicLayout /></Suspense>}>
        <Route path="/report" element={<Report />} />
        <Route path="/track" element={<Track />} />
        <Route path="/track/:code" element={<Track />} />
      </Route>
      <Route path="/login" element={<AuthPage mode="login" />} />
      <Route path="/register" element={<AuthPage mode="register" />} />
      <Route element={<Protected><Suspense fallback={<div className="muted p-8 text-sm">Loading…</div>}><AppLayout /></Suspense></Protected>}>
        <Route index element={<Dashboard />} />
        <Route path="admin" element={<AdminGuard />} />
        <Route path="map" element={<MapPage />} />
        <Route path="twin" element={<Twin />} />
        <Route path="infrastructure" element={<Infrastructure />} />
        <Route path="incidents" element={<Incidents />} />
        <Route path="detection" element={<Detection />} />
        <Route path="maintenance" element={<Maintenance />} />
        <Route path="predictive" element={<Predictive />} />
        <Route path="agents" element={<Agents />} />
        <Route path="reports" element={<Reports />} />
        <Route path="research" element={<Research />} />
        <Route path="live" element={<Live />} />
        <Route path="sla" element={<Sla />} />
        <Route path="emergency" element={<Emergency />} />
        <Route path="devices" element={<Devices />} />
        <Route path="audit" element={<Audit />} />
        <Route path="assistant" element={<Assistant />} />
        <Route path="departments" element={<Departments />} />
        <Route path="analytics" element={<Analytics />} />
        <Route path="review" element={<ReviewQueue />} />
        <Route path="notifications" element={<Notifications />} />
        {NAV.filter((n) => n.phase > CURRENT_PHASE).map((n) => <Route key={n.path} path={n.path.slice(1)} element={<ComingSoon />} />)}
        <Route path="*" element={<ComingSoon />} />
      </Route>
    </Routes></BrowserRouter></QueryClientProvider>
  );
}
function AdminGuard() { const u = useAuth((s) => s.user); return hasPerm(u, 'users:read') ? <Admin /> : <Navigate to="/" replace />; }
