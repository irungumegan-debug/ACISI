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

/** "Nearly your turn" SMS once this many people (or fewer) are ahead. */
export const QMS_NEARLY_NEXT_AHEAD = 2;
/** A called patient who hasn't arrived gets one reminder SMS after this long. */
export const QMS_CALL_REMINDER_MINUTES = 5;
/** Most call SMS for one call (first call + reminder + recalls). */
export const QMS_MAX_CALL_SMS = 3;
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

/** Self-service tickets from the QR poster: at most this many per address in QMS_JOIN_WINDOW_SECONDS. */
export const QMS_JOIN_LIMIT = 5;
export const QMS_JOIN_WINDOW_SECONDS = 10 * 60;

/** Host printed in SMS links (no https:// to keep the SMS short). */
export const QMS_LINK_HOST = 'acisi.co.ke';
