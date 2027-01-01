/**
 * ACISI QMS (queue management) settings. Times are in minutes.
 * See docs/QMS.md for how the queue, the SMS and the reports work.
 */

/** "What could be better?" boxes on the feedback page (keys stored on QmsFeedback.tags). */
export const QMS_FEEDBACK_TAGS = {
  WAITING_TIME: 'Waiting time',
  STAFF_ATTITUDE: 'Staff attitude',
  DOCTOR_EXPLANATION: "Doctor's explanation",
  CLEANLINESS: 'Cleanliness',
  DIRECTIONS: 'Directions',
  PAYMENT: 'Payment',
  OTHER: 'Other',
} as const;
export type QmsFeedbackTag = keyof typeof QMS_FEEDBACK_TAGS;
export const QMS_FEEDBACK_TAG_KEYS = Object.keys(QMS_FEEDBACK_TAGS) as QmsFeedbackTag[];

/**
 * What a patient can say about one room of their visit. The same keys are
 * used for "What went well?" and "What could be better?", so each aspect
 * gets a praise count and a complaint count. `suggestion` is the fixed
 * advice the report gives when patients keep complaining about it.
 */
export const QMS_ASPECTS = {
  WAIT: { label: 'Waiting time', suggestion: 'Cut the wait: open another desk or room at the busiest hours, or move staff here when the line grows.' },
  WELCOME: { label: 'How I was received', suggestion: 'Greet every patient and tell them what happens next.' },
  DIRECTIONS: { label: 'Knowing where to go', suggestion: 'Make it clearer where to go next: signs, and say the room name when calling.' },
  RESPECT: { label: 'Respect and courtesy', suggestion: 'Talk with the team about how patients are spoken to here.' },
  CLEAN: { label: 'Cleanliness', suggestion: 'Check cleaning in this area more often during the day.' },
  GENTLE: { label: 'Handled gently', suggestion: 'Take more care with procedures: tell the patient what you are about to do before you do it.' },
  PRIVACY: { label: 'Privacy', suggestion: 'Give patients more privacy: close the door or screen, and keep voices low.' },
  LISTENED: { label: 'Listened to me', suggestion: 'Let patients finish explaining before moving on, and ask "anything else?".' },
  EXPLAINED: { label: 'Clear explanation', suggestion: 'Explain what was found and the next steps in simple words, and check the patient understood.' },
  TIME_GIVEN: { label: 'Time given to me', suggestion: 'Patients feel rushed: look at how many patients each room sees per hour.' },
  RESULTS_TIME: { label: 'Time for results', suggestion: 'Tell patients when results will be ready, and look at what slows results down.' },
  MEDICINE_AVAILABLE: { label: 'Medicine available', suggestion: 'Check stock of the medicines that run out most often.' },
  HOW_TO_TAKE: { label: 'How to take my medicine', suggestion: 'Explain the dose and timing of every medicine, and write it on the pack.' },
  BILL_CLEAR: { label: 'Clear bill', suggestion: 'Explain each item on the bill before the patient pays.' },
  PAYMENT_OPTIONS: { label: 'Ways to pay', suggestion: 'Patients want more ways to pay: look at which ones they ask for.' },
} as const;
export type QmsAspect = keyof typeof QMS_ASPECTS;

/**
 * Room types for service points (QmsServicePoint.kind) and the aspects a
 * patient is asked about for each. Waiting time comes first everywhere.
 */
export const QMS_ROOM_TYPES = {
  RECEPTION: { label: 'Reception / registration', aspects: ['WAIT', 'WELCOME', 'DIRECTIONS', 'RESPECT', 'CLEAN'] },
  TRIAGE: { label: 'Triage / nurse', aspects: ['WAIT', 'GENTLE', 'RESPECT', 'PRIVACY', 'EXPLAINED'] },
  DOCTOR: { label: 'Doctor / consultation', aspects: ['WAIT', 'LISTENED', 'EXPLAINED', 'TIME_GIVEN', 'RESPECT', 'PRIVACY'] },
  LAB: { label: 'Lab', aspects: ['WAIT', 'EXPLAINED', 'GENTLE', 'RESULTS_TIME', 'CLEAN'] },
  PHARMACY: { label: 'Pharmacy', aspects: ['WAIT', 'MEDICINE_AVAILABLE', 'HOW_TO_TAKE', 'RESPECT'] },
  CASHIER: { label: 'Cashier / payment', aspects: ['WAIT', 'BILL_CLEAR', 'PAYMENT_OPTIONS', 'RESPECT'] },
  OTHER: { label: 'Other', aspects: ['WAIT', 'RESPECT', 'EXPLAINED', 'CLEAN'] },
} as const satisfies Record<string, { label: string; aspects: readonly QmsAspect[] }>;
export type QmsRoomType = keyof typeof QMS_ROOM_TYPES;
export const QMS_ROOM_TYPE_KEYS = Object.keys(QMS_ROOM_TYPES) as QmsRoomType[];

export function roomType(kind: string | null | undefined): QmsRoomType {
  return kind && kind in QMS_ROOM_TYPES ? (kind as QmsRoomType) : 'OTHER';
}

/** A first guess at a room type from a service point's name (the admin can change it). */
export function guessRoomType(name: string): QmsRoomType {
  const n = name.toLowerCase();
  if (/recep|regist|front|records/.test(n)) return 'RECEPTION';
  if (/triage|nurs|vital/.test(n)) return 'TRIAGE';
  if (/doctor|consult|clinician|physician|\bdr\b/.test(n)) return 'DOCTOR';
  if (/lab|sample|specimen/.test(n)) return 'LAB';
  if (/pharm|dispens|chemist|drug/.test(n)) return 'PHARMACY';
  if (/cash|pay|bill|account|finance/.test(n)) return 'CASHIER';
  return 'OTHER';
}

/** "Did you get the help you came for?" answers. */
export const QMS_GOT_HELP = ['YES', 'PARTLY', 'NO'] as const;
export type QmsGotHelp = (typeof QMS_GOT_HELP)[number];

/** Most rooms a patient is asked to rate (the first ones of the visit). */
export const QMS_FEEDBACK_MAX_ROOMS = 6;
/** Reports: mentions an aspect needs before it is named a strength or a thing to work on. */
export const QMS_MIN_ASPECT_MENTIONS = 5;
/** Reports: share of a room's answers an aspect needs to be named (praise or complaint). */
export const QMS_MIN_ASPECT_SHARE = 0.15;
/** Reports: service-time groups for "time with staff" (minutes). */
export const QMS_SERVICE_BANDS: readonly { from: number; to: number | null; label: string }[] = [
  { from: 0, to: 5, label: 'under 5 min' },
  { from: 5, to: 10, label: '5-10 min' },
  { from: 10, to: 20, label: '10-20 min' },
  { from: 20, to: null, label: '20+ min' },
];

/** "Nearly your turn" SMS once this many people (or fewer) are ahead. */
export const QMS_NEARLY_NEXT_AHEAD = 2;
/** A called patient who hasn't arrived gets one reminder SMS after this long. */
export const QMS_CALL_REMINDER_MINUTES = 5;
/** Most call SMS for one call (first call + reminder + recalls). */
export const QMS_MAX_CALL_SMS = 3;
/** "Bring back": a no-show who turns up again goes after this many waiting patients (owner, 29 Dec 2026), not to the front. */
export const QMS_BRING_BACK_AFTER = 2;
/** Alert: patients waiting and nobody called at that service point for this long. */
export const QMS_LINE_STUCK_MINUTES = 20;
/** Alert: one patient waiting this long at one step. */
export const QMS_LONG_WAIT_MINUTES = 90;
/** Alert: a no-show after waiting at least this long (they may have given up and left). */
export const QMS_NO_SHOW_LONG_WAIT_MINUTES = 60;
/** Alert: this many ratings of 1-2 at the same service point within QMS_LOW_RATING_CLUSTER_MINUTES. */
export const QMS_LOW_RATING_CLUSTER_COUNT = 3;
export const QMS_LOW_RATING_CLUSTER_MINUTES = 60;
/** Ratings of this or lower count as low. */
export const QMS_LOW_RATING_MAX = 2;

/** Reports: the rating line a wait group or hour must fall below to be named. */
export const QMS_RATING_LINE = 3.5;
/** Reports: answers a group needs before a statement is written about it. */
export const QMS_MIN_GROUP_ANSWERS = 10;
/** Reports: wait groups (minutes, lower bound inclusive). */
export const QMS_WAIT_BANDS: readonly { from: number; to: number | null; label: string }[] = [
  { from: 0, to: 15, label: '0-15 min' },
  { from: 15, to: 30, label: '15-30 min' },
  { from: 30, to: 60, label: '30-60 min' },
  { from: 60, to: null, label: '60+ min' },
];

/** "Add more" after sending feedback: at most this many characters. */
export const QMS_MORE_FEEDBACK_MAX = 1000;
/** Feedback accepted for this many days after the visit. */
export const QMS_FEEDBACK_DAYS = 7;

/**
 * Words in a feedback comment that raise a same-day alert (English and
 * Swahili). A safety net, not a judge: it misses things and can fire on
 * "not rude at all". Review the list with each clinic.
 */
export const QMS_WARNING_WORDS: readonly string[] = [
  'rude',
  'insult',
  'insulted',
  'shouted',
  'shouting',
  'yelled',
  'abuse',
  'abused',
  'harass',
  'harassed',
  'bribe',
  'wrong medicine',
  'wrong drug',
  'wrong dose',
  'fainted',
  'collapsed',
  'bleeding',
  'unsafe',
  'neglected',
  'ignored',
  'unprofessional',
  'slapped',
  'matusi',
  'alinitusi',
  'walinitusi',
  'dharau',
  'walinidharau',
  'alinidharau',
  'rushwa',
  'hongo',
  'nilizimia',
  'damu',
  'hatari',
];

/** Self-service tickets from the QR poster: at most this many per phone in QMS_JOIN_WINDOW_SECONDS (see publicLimits.ts). */
export const QMS_JOIN_LIMIT = 5;
export const QMS_JOIN_WINDOW_SECONDS = 10 * 60;

/** Check in from home: a remote patient whose turn came has this long to arrive, then the ticket ends. */
export const QMS_REMOTE_GRACE_MINUTES = 10;
/** Check in from home: the travel times a patient can choose (minutes). */
export const QMS_REMOTE_TRAVEL_CHOICES: readonly number[] = [15, 30, 45, 60, 90];
/** Check in from home: time per patient used for the "leave now" estimate when a room has no history yet. */
export const QMS_REMOTE_DEFAULT_SERVICE_MINUTES = 10;
/** Check in from home: at most this many remote tickets per phone in QMS_JOIN_WINDOW_SECONDS. */
export const QMS_REMOTE_JOIN_LIMIT = 3;
/**
 * Backstop per internet address for the public queue pages, in
 * QMS_JOIN_WINDOW_SECONDS: phones on one Wi-Fi share an address, so this is
 * far above a rush (load test 1 Jan 2027: 150 check-ins in 5 minutes).
 */
export const QMS_NETWORK_LIMIT = 300;

/**
 * ACISI clinics: a patient who checked in from the portal (or USSD) gets
 * "leave now" when the estimated wait reaches this many minutes (the portal
 * doesn't ask their travel time).
 */
export const QMS_VISIT_DEFAULT_TRAVEL_MINUTES = 30;

/** Waiting-room screen: calls shown from the last this many minutes (newest first, at most QMS_SCREEN_MAX_CALLS). */
export const QMS_SCREEN_WINDOW_MINUTES = 20;
export const QMS_SCREEN_MAX_CALLS = 8;

/** Host printed in SMS links (no https:// to keep the SMS short). */
export const QMS_LINK_HOST = 'acisi.co.ke';
