import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { PatientAuthProvider } from './context/PatientAuthContext';
import { MarketingLayout, ContentLayout } from './layouts/MarketingLayout';
import { PatientLayout } from './layouts/PatientLayout';
import { RouteSeo } from './components/RouteSeo';
import { HomePage } from './pages/HomePage';
import { HealthcarePage } from './pages/HealthcarePage';
import { QmsPage } from './pages/QmsPage';
import { AboutPage } from './pages/AboutPage';
import { ContactPage } from './pages/ContactPage';
import { SignupPage } from './pages/SignupPage';
import { LoginPage } from './pages/LoginPage';
import { PatientHomePage } from './pages/PatientHomePage';
import { LegalPage } from './pages/LegalPage';
import { QueueTicketPage } from './pages/queue/QueueTicketPage';
import { QueueRemotePage } from './pages/queue/QueueRemotePage';
import { QueueJoinPage } from './pages/queue/QueueJoinPage';
import { QueueScreenPage } from './pages/queue/QueueScreenPage';

export function App() {
  return (
    <BrowserRouter>
      <RouteSeo />
      <PatientAuthProvider>
        <Routes>
          <Route element={<MarketingLayout />}>
            <Route element={<ContentLayout />}>
              <Route path="/" element={<HomePage />} />
              <Route path="/qms" element={<QmsPage />} />
              <Route path="/healthcare" element={<HealthcarePage />} />
              <Route path="/about" element={<AboutPage />} />
              <Route path="/contact" element={<ContactPage />} />
              <Route path="/privacy" element={<LegalPage document="privacy" />} />
              <Route path="/terms" element={<LegalPage document="terms" />} />
              <Route path="/confidentiality-undertaking" element={<LegalPage document="confidentiality" />} />
            </Route>
            <Route path="/signup" element={<SignupPage />} />
            <Route path="/login" element={<LoginPage />} />
          </Route>

          {/* ACISI QMS: the patient's own phone, no login, no site header. */}
          <Route path="/q/:code" element={<QueueTicketPage />} />
          <Route path="/join/:joinCode" element={<QueueJoinPage />} />
          <Route path="/r/:code" element={<QueueRemotePage />} />
          <Route path="/screen/:code" element={<QueueScreenPage />} />
          <Route path="/tv/:code" element={<QueueScreenPage />} />

          <Route element={<PatientLayout />}>
            <Route path="/patient" element={<PatientHomePage />} />
          </Route>
        </Routes>
      </PatientAuthProvider>
    </BrowserRouter>
  );
}
