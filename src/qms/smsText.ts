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
