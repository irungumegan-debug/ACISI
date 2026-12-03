import { renderPrescriptionPdf } from '../../src/services/prescriptionDocument';

/** Same trick as visitRecordDocument.test.ts: decode pdfkit's hex text runs (compression is off). */
function text(pdf: Buffer): string {
  return (pdf.toString('latin1').match(/<[0-9a-fA-F]+>/g) ?? []).map((r) => Buffer.from(r.slice(1, -1), 'hex').toString('latin1')).join('');
}

const data = {
  prescriptionRef: 'RX-ABCD-EFGH',
  clinicName: 'Sunrise Family Clinic',
  clinicCounty: 'Nairobi',
  doctorName: 'Dr Achieng Otieno',
  prescribedAt: new Date('2026-12-03T07:30:00Z'),
  patientName: 'Wanjiru Kamau',
  patientCode: 'ACI-7F2K',
  drugs: [
    { id: 'rx-1', drugName: 'Amoxicillin 500 mg Oral Capsule', dose: '1 capsule', route: 'Oral', frequency: '3 times a day', duration: '5 days', quantity: '15 capsules', instructions: 'Take with food.', text: '', dispenseStatus: null },
  ],
  legacyText: null,
  pharmacyStatus: null,
};

it('has the ACISI logo and motto, clinic, doctor, date, patient and ID, each medicine, and the reference to verify', async () => {
  const pdf = await renderPrescriptionPdf(data);
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  const t = text(pdf);
  for (const s of [
    'ACISI',
    'Healthcare, within reach.',
    'Prescription',
    'RX-ABCD-EFGH',
    'Sunrise Family Clinic, Nairobi',
    'Dr Achieng Otieno',
    '3 December 2026',
    'Wanjiru Kamau (ACISI ID ACI-7F2K)',
    'Amoxicillin 500 mg Oral Capsule',
    'Dose: 1 capsule',
    'Frequency: 3 times a day',
    'Duration: 5 days',
    'Take with food.',
    'quote reference RX-ABCD-EFGH',
  ]) {
    expect(t).toContain(s);
  }
  // The logo is drawn (vector path), not an external file.
  expect(pdf.toString('latin1')).toMatch(/ re|\d+ \d+ m/);
});

it('an older visit without structured lines prints the doctor’s text', async () => {
  const t = text(await renderPrescriptionPdf({ ...data, drugs: [], legacyText: 'Paracetamol 500mg twice daily' }));
  expect(t).toContain('Paracetamol 500mg twice daily');
});
