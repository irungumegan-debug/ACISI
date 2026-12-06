import { EncounterStatus, QmsTicket } from '@prisma/client';
import { prisma } from '../db/prisma';
import { logger } from '../utils/logger';
import { QMS_VISIT_DEFAULT_TRAVEL_MINUTES, QmsRoomType } from './constants';
import {
  callTicket,
  closeCancelled,
  createTicket,
  endVisit,
  entryPoint,
  isOnTheWay,
  markArrived,
  noShow,
  QmsError,
  sendOn,
  setDesk,
} from './ticketService';

/**
 * One ticket per ACISI visit (docs/QMS.md, "ACISI clinics: one ticket for
 * the whole visit"). In a full ACISI clinic with the queue switched on, a
 * visit gets a QMS ticket when it starts (walk-in or check-in from the
 * portal), and the ticket follows the visit from room to room:
 *
 *   waiting / with the doctor     -> the Doctor room
 *   lab tests requested            -> the Lab room
 *   doctor signed, not checked out -> the Cashier room (Pharmacy while a
 *                                     prescription is with the pharmacy)
 *   checked out                    -> done (feedback SMS), or Pharmacy
 *                                     first if the medicines aren't given yet
 *
 * Staff call the patient into a room (screen, chime and SMS) when they open
 * them: the doctor's Call next or opening a patient, the lab or pharmacy
 * opening an order. The ticket keeps no name and no health information;
 * its link to the visit is cleared when the ticket closes.
 *
 * Nothing here may ever block or undo clinical work: every entry point
 * catches its own errors and only logs them.
 */

type Stop = { room: QmsRoomType } | { end: 'DONE' | 'CANCEL' };

/** Rooms tried in order for each step of the visit (first active one wins). */
const ROOMS: Record<'DOCTOR' | 'LAB' | 'PHARMACY' | 'CASHIER', QmsRoomType[]> = {
  DOCTOR: ['DOCTOR'],
  LAB: ['LAB'],
  PHARMACY: ['PHARMACY'],
  CASHIER: ['CASHIER', 'RECEPTION'],
};

/** A full ACISI clinic with the queue on (queue-only clients have no ACISI visits). */
async function followsVisits(clinicId: string): Promise<boolean> {
  const clinic = await prisma.clinic.findUnique({
    where: { id: clinicId },
    select: { qmsEnabled: true, qmsOnly: true, isActive: true },
  });
  return Boolean(clinic?.qmsEnabled && !clinic.qmsOnly && clinic.isActive);
}

/** Where the visit is now, as a stop of the queue. */
export function stopForVisit(visit: { status: EncounterStatus; pharmacySent: boolean } | null): Stop {
  if (!visit) return { end: 'CANCEL' };
  switch (visit.status) {
    case 'WAITING':
    case 'IN_CONSULTATION':
      return { room: 'DOCTOR' };
    case 'AWAITING_LAB':
      return { room: 'LAB' };
    case 'READY_FOR_CHECKOUT':
      return { room: visit.pharmacySent ? 'PHARMACY' : 'CASHIER' };
    case 'DONE':
      return visit.pharmacySent ? { room: 'PHARMACY' } : { end: 'DONE' };
    default:
      return { end: 'CANCEL' };
  }
}

/** The clinic's active service point for a room type, or null when it has none. */
export async function pointForRoom(
  clinicId: string,
  room: QmsRoomType,
): Promise<{ id: string; name: string } | null> {
  const kinds = ROOMS[room as keyof typeof ROOMS] ?? [room];
  for (const kind of kinds) {
    const point = await prisma.qmsServicePoint.findFirst({
      where: { clinicId, kind, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, name: true },
    });
    if (point) return point;
  }
  if (room === 'DOCTOR') {
    // No Doctor room set up: the first line still gives the patient a number.
    try {
      const first = await entryPoint(clinicId);
      return { id: first.id, name: first.name };
    } catch {
      return null;
    }
  }
  return null;
}

async function loadVisit(encounterId: string) {
  return prisma.encounter.findUnique({
    where: { id: encounterId },
    select: {
      id: true,
      clinicId: true,
      status: true,
      patient: { select: { phoneNumber: true, smsOptOut: true, deletedAt: true } },
      checkIn: { select: { source: true, ussdSessionId: true, status: true } },
      pharmacyOrder: { select: { status: true } },
    },
  });
}
type Visit = NonNullable<Awaited<ReturnType<typeof loadVisit>>>;

/** Checked in at the clinic (front desk walk-in, or staff checking in a booking): not on the way. */
function startedAtClinic(visit: Visit): boolean {
  return (
    visit.checkIn.source === 'WALK_IN' ||
    visit.checkIn.ussdSessionId.startsWith('STAFF-') ||
    visit.checkIn.ussdSessionId.startsWith('WALKIN-')
  );
}

/**
 * Brings the visit's ticket in line with the visit: creates it when the
 * visit starts, moves it when the visit moves on, closes it when the visit
 * is over. Safe to call any number of times, from anywhere, after any change
 * to a visit. Never throws.
 */
export async function syncVisitTicket(encounterId: string): Promise<void> {
  try {
    await sync(encounterId);
  } catch (err) {
    if (err instanceof QmsError && err.status === 409) return; // another update got there first
    logger.error({ err, encounterId }, 'QMS: could not update the ticket for this visit');
  }
}

async function sync(encounterId: string): Promise<void> {
  const visit = await loadVisit(encounterId);
  const ticket = await prisma.qmsTicket.findUnique({ where: { encounterId } });
  if (!visit) {
    if (ticket && (ticket.status === 'WAITING' || ticket.status === 'CALLED' || ticket.status === 'NO_SHOW'))
      await closeCancelled(ticket);
    return;
  }
  const pharmacySent = visit.pharmacyOrder?.status === 'SENT';
  const stop =
    visit.patient.deletedAt || visit.checkIn.status === 'CANCELLED'
      ? ({ end: 'CANCEL' } as Stop)
      : stopForVisit({ status: visit.status, pharmacySent });

  if (!ticket) {
    if (!('room' in stop) || !(await followsVisits(visit.clinicId))) return;
    const point = await pointForRoom(visit.clinicId, stop.room);
    if (!point) return;
    const atClinic = startedAtClinic(visit) || stop.room !== 'DOCTOR';
    await createTicket({
      clinicId: visit.clinicId,
      servicePointId: point.id,
      source: atClinic ? 'DESK' : 'REMOTE',
      phone: visit.patient.smsOptOut ? null : visit.patient.phoneNumber,
      travelMinutes: atClinic ? undefined : QMS_VISIT_DEFAULT_TRAVEL_MINUTES,
      encounterId,
    });
    return;
  }

  if (ticket.status === 'DONE' || ticket.status === 'CANCELLED') return;
  if ('end' in stop) {
    if (stop.end === 'DONE') await endVisit(ticket);
    else await closeCancelled(ticket);
    return;
  }
  const point = await pointForRoom(visit.clinicId, stop.room);
  // The clinic has no room for this step (e.g. no Lab line): the ticket waits where it is.
  if (!point || point.id === ticket.servicePointId) return;
  // Past the doctor: a patient from home was clearly seen, so is here.
  if (isOnTheWay(ticket) && stop.room !== 'DOCTOR') await markArrivedQuietly(ticket);
  await sendOn(await reload(ticket), point.id);
}

async function reload(ticket: QmsTicket): Promise<QmsTicket> {
  return prisma.qmsTicket.findUniqueOrThrow({ where: { id: ticket.id } });
}

async function markArrivedQuietly(ticket: QmsTicket): Promise<void> {
  if (ticket.status !== 'WAITING') {
    await prisma.qmsTicket.update({ where: { id: ticket.id }, data: { arrivedAt: new Date() } });
    return;
  }
  await markArrived(ticket.clinicId, ticket.id);
}

/**
 * A staff member opened this visit in their room (doctor, lab, pharmacy,
 * cashier): call the patient in (screen, chime, SMS), unless already called
 * there. Only when the ticket is waiting in that room's line. The room is
 * named after the staff member's desk, else `roomLabel`, else their name.
 * Never throws.
 */
export async function callVisitTicket(
  encounterId: string,
  staffId: string,
  room: QmsRoomType,
  roomLabel?: string,
): Promise<void> {
  try {
    const ticket = await prisma.qmsTicket.findUnique({ where: { encounterId } });
    if (!ticket || ticket.status === 'DONE' || ticket.status === 'CANCELLED') return;
    if (ticket.status === 'CALLED' && ticket.calledByStaffId === staffId) return;
    const point = await pointForRoom(ticket.clinicId, room);
    if (!point || point.id !== ticket.servicePointId) return;
    const label =
      roomLabel ??
      (await prisma.staff.findUnique({ where: { id: staffId }, select: { name: true } }))?.name ??
      point.name;
    await callTicket(staffId, ticket.clinicId, ticket.id, label);
  } catch (err) {
    logger.error({ err, encounterId }, 'QMS: could not call the patient for this visit');
  }
}

/** syncVisitTicket for the visit of a check-in (when only the check-in is at hand). */
export async function syncCheckInTicket(checkInId: string): Promise<void> {
  try {
    const visit = await prisma.encounter.findUnique({ where: { checkInId }, select: { id: true } });
    if (visit) await syncVisitTicket(visit.id);
  } catch (err) {
    logger.error({ err, checkInId }, 'QMS: could not update the ticket for this check-in');
  }
}

export interface VisitTicketView {
  ticketId: string;
  number: number;
  publicCode: string;
  status: QmsTicket['status'];
  onTheWay: boolean;
  priority: boolean;
  calledTo: string | null;
}

/** Ticket numbers for a set of visits (queues show them next to the patient's name). */
export async function ticketsForVisits(encounterIds: string[]): Promise<Map<string, VisitTicketView>> {
  if (encounterIds.length === 0) return new Map();
  const tickets = await prisma.qmsTicket.findMany({ where: { encounterId: { in: encounterIds } } });
  return new Map(
    tickets.map((t) => [
      t.encounterId!,
      {
        ticketId: t.id,
        number: t.number,
        publicCode: t.publicCode,
        status: t.status,
        onTheWay: isOnTheWay(t),
        priority: t.priority,
        calledTo: t.status === 'CALLED' ? t.calledDeskLabel : null,
      },
    ]),
  );
}

/**
 * The doctor's Call next: the first patient in their queue who is waiting
 * at the clinic. Priority tickets first, then the queue's own order.
 * Skipped: patients checking in from home who haven't arrived, and patients
 * marked "Not here" (the front desk brings them back). Returns the visit to
 * open, or null, with how many were skipped for being on the way.
 */
export async function nextVisitToCall(
  queue: { encounterId: string; status: EncounterStatus }[],
): Promise<{ encounterId: string | null; onTheWay: number; notHere: number }> {
  const waiting = queue.filter((q) => q.status === 'WAITING');
  const tickets = await ticketsForVisits(waiting.map((q) => q.encounterId));
  let onTheWay = 0;
  let notHere = 0;
  const callable = waiting.filter((q) => {
    const t = tickets.get(q.encounterId);
    if (!t) return true;
    if (t.onTheWay) onTheWay++;
    else if (t.status === 'NO_SHOW') notHere++;
    return !t.onTheWay && t.status !== 'NO_SHOW';
  });
  const first = callable.find((q) => tickets.get(q.encounterId)?.priority) ?? callable[0];
  return { encounterId: first?.encounterId ?? null, onTheWay, notHere };
}

/**
 * The doctor called the patient and they didn't come: the ticket is a
 * no-show (the front desk can bring them back to the front of the line)
 * and the visit goes back to waiting. Returns false when the visit has no
 * called ticket.
 */
export async function visitNotHere(encounterId: string, clinicId: string, staffId: string): Promise<boolean> {
  const ticket = await prisma.qmsTicket.findFirst({ where: { encounterId, clinicId, status: 'CALLED' } });
  if (!ticket) return false;
  await noShow(staffId, clinicId, ticket.id);
  await prisma.encounter.updateMany({
    where: { id: encounterId, clinicId, status: 'IN_CONSULTATION' },
    data: { status: 'WAITING' },
  });
  return true;
}

/** The queue as a doctor sees it: on for this clinic (and not queue-only), and the room name patients are sent to. */
export async function doctorQms(
  clinicId: string,
  staffId: string,
): Promise<{ on: boolean; room: string | null }> {
  if (!(await followsVisits(clinicId))) return { on: false, room: null };
  const desk = await prisma.qmsDesk.findUnique({
    where: { staffId },
    select: { label: true, clinicId: true },
  });
  return { on: true, room: desk && desk.clinicId === clinicId ? desk.label : null };
}

/** The doctor names their room ("Room 2"): shown on the screen and in the call SMS. Null when the queue isn't on. */
export async function setDoctorRoom(
  clinicId: string,
  staffId: string,
  room: string,
): Promise<{ on: boolean; room: string | null } | null> {
  if (!(await followsVisits(clinicId))) return null;
  const point = await pointForRoom(clinicId, 'DOCTOR');
  if (!point) return null;
  await setDesk({ staffId, clinicId, servicePointId: point.id, label: room, status: 'AVAILABLE' });
  return doctorQms(clinicId, staffId);
}
