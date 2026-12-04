import { RoutineReportsPage } from './pages/RoutineReportsPage';
import { SurveillancePage } from './pages/SurveillancePage';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ProtectedLayout } from './components/ProtectedLayout';
import { LoginPage } from './pages/LoginPage';
import { QueuePage } from './pages/QueuePage';
import { PatientsPage } from './pages/PatientsPage';
import { PatientDetailPage } from './pages/PatientDetailPage';
import { SettingsPage } from './pages/SettingsPage';
import { NationalHiePage } from './pages/NationalHiePage';
import { VisitVitalsPage } from './pages/VisitVitalsPage';
import { DoctorQueuePage } from './pages/DoctorQueuePage';
import { DoctorEncounterPage } from './pages/DoctorEncounterPage';
import { AppointmentsPage } from './pages/AppointmentsPage';
import { DoctorAppointmentsPage } from './pages/DoctorAppointmentsPage';
import { WalkInPage } from './pages/WalkInPage';
import { CheckoutPage } from './pages/CheckoutPage';
import { DailySummaryPage } from './pages/DailySummaryPage';
import { LabQueuePage } from './pages/LabQueuePage';
import { LabOrderPage } from './pages/LabOrderPage';
import { PharmacyQueuePage } from './pages/PharmacyQueuePage';
import { PharmacyOrderPage } from './pages/PharmacyOrderPage';
import { QmsBoardPage } from './pages/qms/QmsBoardPage';
import { QmsDeskPage } from './pages/qms/QmsDeskPage';
import { QmsAlertsPage } from './pages/qms/QmsAlertsPage';
import { QmsReportsPage } from './pages/qms/QmsReportsPage';
import { QmsSetupPage } from './pages/qms/QmsSetupPage';

/** A doctor's home is their own queue, a lab technician's the lab queue, a pharmacist's the pharmacy queue; everyone else lands on the front-desk queue. */
function HomeRedirect() {
  const { session } = useAuth();
  if (session?.qmsOnly) {
    const deskFirst = session.role !== 'ADMIN' && session.role !== 'RECEPTIONIST';
    return <Navigate to={deskFirst ? '/qms/desk' : '/qms/board'} replace />;
  }
  const target =
    session?.role === 'DOCTOR' ? '/doctor/queue' : session?.role === 'LAB_TECHNICIAN' ? '/lab/queue' : session?.role === 'PHARMACIST' ? '/pharmacy/queue' : '/queue';
  return <Navigate to={target} replace />;
}

// Deliberately NOT `import.meta.env.PROD ? '/console' : '/'` — that was the
// actual bug. import.meta.env.BASE_URL is populated straight from
// vite.config.ts's `base` (itself resolved from Vite's `command` argument:
// 'build' vs 'serve' — never wrong). `import.meta.env.PROD`/`.MODE` go
// through a *separate* Vite mechanism that, we proved empirically, silently
// falls back to a development-mode build (unminified, PROD=false) when the
// host's build environment has NODE_ENV set to anything other than
// 'production' — which Railway's build container does, for the same reason
// its runtime container does (see src/app.ts's static-serving fix). That
// produced a real, deployed bundle with basename='/' baked in, which is why
// "/console/queue" matched no route: this file was the actual bug, not a
// stale build. BASE_URL always has a trailing slash ('/' or '/console/'),
// which React Router's basename prop doesn't want — hence the strip below.
const basename = import.meta.env.BASE_URL.length > 1 ? import.meta.env.BASE_URL.replace(/\/$/, '') : import.meta.env.BASE_URL;

export function App() {
  return (
    <BrowserRouter basename={basename}>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route element={<ProtectedLayout />}>
            <Route path="/" element={<HomeRedirect />} />
            <Route path="/queue" element={<QueuePage />} />
            <Route path="/walk-in" element={<WalkInPage />} />
            <Route path="/checkout/:encounterId" element={<CheckoutPage />} />
            <Route path="/reports/daily" element={<DailySummaryPage />} />
            <Route path="/reports/routine" element={<RoutineReportsPage />} />
            <Route path="/patients" element={<PatientsPage />} />
            <Route path="/patients/:id" element={<PatientDetailPage />} />
            <Route path="/appointments" element={<AppointmentsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/national-hie" element={<NationalHiePage />} />
            <Route path="/visits/:encounterId/vitals" element={<VisitVitalsPage />} />
            <Route path="/surveillance" element={<SurveillancePage />} />
            <Route path="/doctor/queue" element={<DoctorQueuePage />} />
            <Route path="/doctor/appointments" element={<DoctorAppointmentsPage />} />
            <Route path="/doctor/encounters/:id" element={<DoctorEncounterPage />} />
            <Route path="/lab/queue" element={<LabQueuePage />} />
            <Route path="/lab/orders/:id" element={<LabOrderPage />} />
            <Route path="/pharmacy/queue" element={<PharmacyQueuePage />} />
            <Route path="/pharmacy/orders/:id" element={<PharmacyOrderPage />} />
            <Route path="/qms/board" element={<QmsBoardPage />} />
            <Route path="/qms/desk" element={<QmsDeskPage />} />
            <Route path="/qms/alerts" element={<QmsAlertsPage />} />
            <Route path="/qms/reports" element={<QmsReportsPage />} />
            <Route path="/qms/setup" element={<QmsSetupPage />} />
          </Route>
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
}
