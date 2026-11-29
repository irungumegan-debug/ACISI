import { Router } from 'express';
import { portalAuthRouter } from './auth';
import { portalCheckinRouter, portalRecordsRouter } from './checkin';
import { portalAppointmentsRouter } from './appointments';
import { portalLegalRouter } from './legal';
import { portalDetailsRouter } from './details';
import { portalSharingRouter } from './sharing';
import { portalSmsPreferenceRouter } from './smsPreference';
import { portalFeesRouter } from './fees';
import { portalFilesRouter } from './files';
import { portalAllergiesRouter } from './allergies';
import { portalVisitTodayRouter } from './visitToday';

export const portalRouter = Router();

portalRouter.use('/', portalAuthRouter);
portalRouter.use('/checkin', portalCheckinRouter);
portalRouter.use('/records', portalRecordsRouter);
portalRouter.use('/appointments', portalAppointmentsRouter);
portalRouter.use('/legal', portalLegalRouter);
portalRouter.use('/details', portalDetailsRouter);
portalRouter.use('/sharing', portalSharingRouter);
portalRouter.use('/sms-preference', portalSmsPreferenceRouter);
portalRouter.use('/fees', portalFeesRouter);
portalRouter.use('/files', portalFilesRouter);
portalRouter.use('/allergies', portalAllergiesRouter);
portalRouter.use('/visit-today', portalVisitTodayRouter);
