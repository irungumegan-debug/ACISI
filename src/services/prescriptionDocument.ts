import PDFDocument from 'pdfkit';
import { prisma } from '../db/prisma';
import { ensurePrescriptionRef, patientPrescriptionStatus, PatientPrescriptionStatus } from './pharmacyService';
import { PrescriptionDrugView, toPrescriptionDrugView } from './prescriptionService';

/**
 * The patient's prescription as a one-page PDF, to show at any pharmacy
 * (the clinic's own or an outside one): ACISI logo and motto, clinic,
 * doctor, date, patient name and ACISI ID, each medicine with dose,
 * frequency and duration, and the prescription reference the issuing clinic
 * can look up to verify it (pharmacyService.verifyPrescription).
 *
 * Who can get it: the logged-in patient for their own visits
 * (portal/prescriptions.ts) and staff of the issuing clinic
 * (dashboard/prescriptions.ts). Both look the visit up together with the
 * patient or clinic, so another ID in the URL is a 404.
 */

export const ACISI_MOTTO = 'Healthcare, within reach.';

/** The "A" of ACISI's logo in a 100x100 box (same path as web/src/components/Logo.tsx). */
const A_GLYPH_PATH =
  'M46 21 L52.7 21 L70.2 71 L74.4 72.6 L74.4 75 L57.6 75 L57.6 72.6 L61.7 71.2 L57.9 60 L36.8 60 L33.2 71.2 ' +
  'L37.6 72.6 L37.6 75 L25.8 75 L25.8 72.6 L29.6 71 Z M47 28.9 L38.3 55.5 L56.3 55.5 Z';

const NAVY = '#0a0f24';
const GOLD = '#b8892c';
const GREY = '#555555';

export interface PrescriptionDocumentData {
  prescriptionRef: string;
  clinicName: string;
  clinicCounty: string | null;
  doctorName: string | null;
  prescribedAt: Date;
  patientName: string;
  patientCode: string;
  drugs: PrescriptionDrugView[];
  /** Visits signed before structured prescriptions: the doctor's text, one medicine per line. */
  legacyText: string | null;
  pharmacyStatus: PatientPrescriptionStatus | null;
}

/**
 * Loads one visit's prescription for the PDF, or null when the visit
 * doesn't match (not this patient's / not this clinic's) or has no signed
 * prescription. Gives the visit a reference if it has none yet.
 */
export async function loadPrescriptionDocument(scope: { encounterId: string; patientId: string } | { encounterId: string; clinicId: string }): Promise<PrescriptionDocumentData | null> {
  const where = 'patientId' in scope ? { id: scope.encounterId, patientId: scope.patientId } : { id: scope.encounterId, clinicId: scope.clinicId };
  const encounter = await prisma.encounter.findFirst({
    where,
    include: {
      clinic: { select: { name: true, county: true } },
      consultedByStaff: { select: { name: true } },
      patient: { select: { firstName: true, lastName: true, patientCode: true } },
      prescriptionItems: { orderBy: { position: 'asc' } },
      pharmacyOrder: { select: { status: true } },
    },
  });
  if (!encounter || !encounter.consultedAt) return null;
  if (encounter.prescriptionItems.length === 0 && !encounter.prescription?.trim()) return null;
  const prescriptionRef = encounter.prescriptionRef ?? (await ensurePrescriptionRef(encounter.id));
  return {
    prescriptionRef,
    clinicName: encounter.clinic.name,
    clinicCounty: encounter.clinic.county,
    doctorName: encounter.consultedByStaff?.name ?? null,
    prescribedAt: encounter.consultedAt,
    patientName: `${encounter.patient.firstName} ${encounter.patient.lastName}`.trim(),
    patientCode: encounter.patient.patientCode,
    drugs: encounter.prescriptionItems.map(toPrescriptionDrugView),
    legacyText: encounter.prescriptionItems.length === 0 ? encounter.prescription : null,
    pharmacyStatus: patientPrescriptionStatus(encounter.pharmacyOrder),
  };
}

function kenyaDate(d: Date): string {
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Nairobi' });
}

function drawLogo(doc: PDFKit.PDFDocument, x: number, y: number, size: number): void {
  const s = size / 100;
  doc.save();
  doc.translate(x, y).scale(s);
  doc.circle(50, 50, 46).lineWidth(3).strokeColor(GOLD).stroke();
  doc.path(A_GLYPH_PATH).fillColor(GOLD).fill('even-odd');
  doc.restore();
}

/** Compression off, like the visit record: a small text document, kept inspectable. */
export function renderPrescriptionPdf(data: PrescriptionDocumentData): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, compress: false, info: { Title: `Prescription ${data.prescriptionRef}`, Author: 'ACISI' } });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const left = doc.page.margins.left;
    const right = doc.page.width - doc.page.margins.right;
    const width = right - left;

    // ACISI header: logo, wordmark, motto; reference on the right.
    const top = doc.y;
    drawLogo(doc, left, top, 46);
    doc.font('Helvetica-Bold').fontSize(20).fillColor(NAVY).text('ACISI', left + 56, top + 4, { lineBreak: false });
    doc.font('Helvetica-Oblique').fontSize(10).fillColor(GOLD).text(ACISI_MOTTO, left + 56, top + 28, { lineBreak: false });
    doc.font('Helvetica').fontSize(9).fillColor(GREY).text('Prescription reference', left, top + 4, { width, align: 'right' });
    doc.font('Helvetica-Bold').fontSize(14).fillColor(NAVY).text(data.prescriptionRef, left, top + 17, { width, align: 'right' });
    doc.y = top + 58;
    doc.moveTo(left, doc.y).lineTo(right, doc.y).lineWidth(1).strokeColor('#cccccc').stroke();
    doc.moveDown(1);

    doc.font('Helvetica-Bold').fontSize(18).fillColor(NAVY).text('Prescription', left, doc.y, { width, align: 'center' });
    doc.moveDown(1);

    const row = (label: string, value: string) => {
      doc.font('Helvetica').fontSize(10).fillColor(GREY).text(label, left, doc.y, { continued: true, width });
      doc.font('Helvetica').fontSize(11).fillColor('#000000').text(`  ${value}`);
    };
    row('Clinic:', data.clinicCounty ? `${data.clinicName}, ${data.clinicCounty}` : data.clinicName);
    row('Doctor:', data.doctorName ?? 'Not recorded');
    row('Date:', kenyaDate(data.prescribedAt));
    row('Patient:', `${data.patientName} (ACISI ID ${data.patientCode})`);
    doc.moveDown(1.2);

    doc.font('Helvetica-Bold').fontSize(13).fillColor(NAVY).text('Medicines', left);
    doc.moveDown(0.4);
    if (data.drugs.length > 0) {
      data.drugs.forEach((d, i) => {
        doc.font('Helvetica-Bold').fontSize(11).fillColor('#000000').text(`${i + 1}. ${d.drugName}`, left, doc.y, { width });
        const parts = [
          `Dose: ${d.dose}${d.route && d.route !== 'Oral' ? ` (${d.route})` : ''}`,
          `Frequency: ${d.frequency}`,
          `Duration: ${d.duration ?? 'as directed'}`,
          ...(d.quantity ? [`Quantity: ${d.quantity}`] : []),
        ];
        doc.font('Helvetica').fontSize(10.5).text(parts.join('   ·   '), left + 14, doc.y, { width: width - 14 });
        if (d.instructions) doc.fontSize(10).fillColor(GREY).text(d.instructions, left + 14, doc.y, { width: width - 14 }).fillColor('#000000');
        doc.moveDown(0.5);
      });
    } else {
      doc.font('Helvetica').fontSize(11).fillColor('#000000').text(data.legacyText ?? 'Not recorded', left, doc.y, { width });
    }

    doc.moveDown(1.5);
    doc.moveTo(left, doc.y).lineTo(right, doc.y).lineWidth(1).strokeColor('#cccccc').stroke();
    doc.moveDown(0.6);
    doc
      .font('Helvetica')
      .fontSize(9.5)
      .fillColor(GREY)
      .text(
        `Prescribed and signed electronically via ACISI${data.doctorName ? ` by ${data.doctorName}` : ''} at ${data.clinicName}. ` +
          `To verify this prescription, contact ${data.clinicName} and quote reference ${data.prescriptionRef}.`,
        left,
        doc.y,
        { width },
      );
    doc.end();
  });
}
