import fs from 'node:fs';
import { auditAccessDenied } from './services/securityAudit';
import path from 'node:path';
import express, { Express } from 'express';
// Patches Express's shared Router/Route prototypes so a rejected promise
// from an async route handler is forwarded to errorHandler below instead of
// becoming an unhandled rejection that crashes the process — Express 4
// doesn't do this itself (Express 5 does), and virtually every handler in
// this codebase is `async (req, res) => ...` with no try/catch.
import 'express-async-errors';
import cookieParser from 'cookie-parser';
import { ussdRouter } from './ussd/router';
import { mpesaRouter } from './mpesa/router';
import { dashboardRouter } from './dashboard/router';
import { portalRouter } from './portal/router';
import { clinicsRouter } from './clinics/router';
import { ownerRouter } from './owner/router';
import { qmsPublicRouter } from './qms/publicRouter';
import { qmsApiRouter } from './qms/integration/apiRouter';
import { fhirRouter } from './fhir/router';
import { FHIR_BASE_PATH } from './fhir/mappers';
import { requestLogger } from './middleware/requestLogger';
import { checkReadiness } from './health/readiness';
import { errorHandler } from './middleware/errorHandler';
import { logger } from './utils/logger';
import { env } from './config/env';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');

  // Railway (and most PaaS hosts) terminate TLS at an edge proxy and forward
  // requests to this process over plain HTTP, setting X-Forwarded-Proto to
  // tell us the original scheme. Without trusting that header, req.secure is
  // always false behind such a proxy — which is what session cookies' Secure
  // flag below relies on to know whether it's actually safe to set.
  app.set('trust proxy', 1);

  app.use(requestLogger);
  // Every 403 to a logged-in person goes in the audit log as ACCESS_DENIED.
  app.use(auditAccessDenied);
  app.use(express.urlencoded({ extended: true }));
  app.use(express.json());
  app.use(cookieParser());

  app.get('/healthz', (_req, res) => {
    res.status(200).json({ status: 'ok' });
  });
  // Deep check for the uptime monitor: database, Redis and the queue job (src/health/readiness.ts).
  app.get('/readyz', async (_req, res) => {
    const r = await checkReadiness();
    res.set('Cache-Control', 'no-store');
    res.status(r.ok ? 200 : 503).json({ status: r.ok ? 'ok' : 'unavailable', checks: r.checks });
  });

  // Off unless USSD_ENABLED=true (see env.ts): with it off, Africa's
  // Talking (or anyone else) gets a plain 404 and no USSD menu runs.
  if (env.USSD_ENABLED) {
    app.use('/api/ussd', ussdRouter);
  }
  app.use('/api/mpesa', mpesaRouter);
  app.use('/api/staff', dashboardRouter);
  app.use('/api/patients', portalRouter);
  app.use('/api/clinics', clinicsRouter);
  app.use('/api/owner', ownerRouter);
  // ACISI QMS public pages' API: a patient's live ticket, feedback, QR join.
  // ACISI QMS API for a hospital's own system: off (404) unless QMS_API_ENABLED=true.
  if (env.QMS_API_ENABLED) app.use('/api/qms/v1', qmsApiRouter);
  app.use('/api/qms', qmsPublicRouter);
  // HL7 FHIR R4 (Kenya HIE readiness): /fhir/r4/metadata, /fhir/r4/Patient/:id/$everything
  app.use(FHIR_BASE_PATH, fhirRouter);

  // Three separate SPA builds, served statically from this same
  // process/origin — no CORS needed, and session cookies work the same way
  // they do in dev via each app's Vite proxy. The staff/doctor console
  // lives under /console, the owner site under /owner; everything else
  // (marketing site, signup/login, patient portal) is the web/ app at the
  // root.
  //
  // Gated on the built dist/ directories actually existing on disk, not on
  // NODE_ENV — some hosts (Railway among them) don't set NODE_ENV=production
  // unless you add it yourself, and gating this on an env var a platform
  // might silently leave at its 'development' default previously meant the
  // entire frontend (including every catch-all route) just never mounted,
  // with no error, only "Cannot GET" on every page. Checking for the actual
  // build output is what determines whether there's anything to serve.
  const webDist = path.join(__dirname, '../web/dist');
  const dashboardDist = path.join(__dirname, '../dashboard/dist');
  const ownerDist = path.join(__dirname, '../owner/dist');
  const hasDashboardBuild = fs.existsSync(path.join(dashboardDist, 'index.html'));
  const hasOwnerBuild = fs.existsSync(path.join(ownerDist, 'index.html'));
  const hasWebBuild = fs.existsSync(path.join(webDist, 'index.html'));

  if (hasDashboardBuild) {
    app.use('/console', express.static(dashboardDist));
    app.get('/console/*', (_req, res) => {
      res.sendFile(path.join(dashboardDist, 'index.html'));
    });
  } else {
    logger.warn({ dashboardDist }, 'dashboard/dist not found — /console will 404. Did the dashboard build run?');
  }

  if (hasOwnerBuild) {
    app.use('/owner', express.static(ownerDist));
    app.get('/owner/*', (_req, res) => {
      res.sendFile(path.join(ownerDist, 'index.html'));
    });
  } else {
    logger.warn({ ownerDist }, 'owner/dist not found — /owner will 404. Did the owner build run?');
  }

  if (hasWebBuild) {
    app.use(express.static(webDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/console') || req.path.startsWith('/owner')) {
        next();
        return;
      }
      res.sendFile(path.join(webDist, 'index.html'));
    });
  } else {
    logger.warn({ webDist }, 'web/dist not found — the marketing site/patient portal will 404. Did the web build run?');
  }

  app.use(errorHandler);

  return app;
}
