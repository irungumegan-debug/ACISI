import { QMS_LINK_HOST } from './constants';

/** 47 -> "047". */
export function ticketLabel(number: number): string {
  return String(number).padStart(3, '0');
}

export function ticketLink(publicCode: string): string {
  return `${QMS_LINK_HOST}/q/${publicCode}`;
}

function ahead(n: number): string {
  if (n <= 0) return 'You are next.';
  return `${n} ${n === 1 ? 'person' : 'people'} ahead of you.`;
}

/** Sent when the ticket is taken. */
export function ticketSms(input: { clinicName: string; number: number; pointName: string; peopleAhead: number; publicCode: string }): string {
  return `${input.clinicName}: Your ticket is ${ticketLabel(input.number)} for ${input.pointName}. ${ahead(input.peopleAhead)} We will text you when it is your turn. Live: ${ticketLink(input.publicCode)}`;
}

/** Sent when a ticket moves to the next service point. */
export function movedSms(input: { clinicName: string; number: number; pointName: string; peopleAhead: number }): string {
  return `${input.clinicName}: Ticket ${ticketLabel(input.number)}, next is ${input.pointName}. ${ahead(input.peopleAhead)} Please wait to be called.`;
}

export function nearlyNextSms(input: { clinicName: string; number: number; pointName: string; peopleAhead: number }): string {
  return `${input.clinicName}: Ticket ${ticketLabel(input.number)}, nearly your turn for ${input.pointName}. ${ahead(input.peopleAhead)} Please stay close.`;
}

export function callSms(input: { clinicName: string; number: number; deskLabel: string; reminder: boolean }): string {
  const lead = input.reminder ? 'Reminder: ticket' : 'Ticket';
  return `${input.clinicName}: ${lead} ${ticketLabel(input.number)}, please go to ${input.deskLabel} now.`;
}

export function feedbackSms(input: { clinicName: string; publicCode: string }): string {
  return `Thank you for visiting ${input.clinicName}. How was your visit? Rate it in 1 minute: ${ticketLink(input.publicCode)}`;
}

/** Sent when a patient checks in from home (the only way they get the link). */
export function remoteTicketSms(input: { clinicName: string; number: number; peopleAhead: number; publicCode: string; leaveNow: boolean }): string {
  const when = input.leaveNow ? 'Please leave for the clinic now.' : 'We will text you when to leave.';
  return `${input.clinicName}: You checked in from home. Ticket ${ticketLabel(input.number)}. ${ahead(input.peopleAhead)} ${when} On arrival scan the QR poster at the entrance. Live: ${ticketLink(input.publicCode)}`;
}

export function leaveNowSms(input: { clinicName: string; number: number; peopleAhead: number }): string {
  return `${input.clinicName}: Ticket ${ticketLabel(input.number)}, please leave for the clinic now. ${ahead(input.peopleAhead)} On arrival scan the QR poster at the entrance.`;
}

export function remoteTurnSms(input: { clinicName: string; number: number; graceMinutes: number }): string {
  return `${input.clinicName}: Ticket ${ticketLabel(input.number)}, it is your turn now. Please arrive and scan the QR poster within ${input.graceMinutes} minutes, or your place will be given up.`;
}

export function remoteExpiredSms(input: { clinicName: string; number: number }): string {
  return `${input.clinicName}: Ticket ${ticketLabel(input.number)} has ended because you did not arrive in time. You can take a new ticket at the clinic.`;
}
