/** Words on the patient's queue pages, in English and Kiswahili. */

export type Lang = 'en' | 'sw';

const LANG_KEY = 'acisi-qms-lang';

export function savedLang(): Lang {
  try {
    return localStorage.getItem(LANG_KEY) === 'sw' ? 'sw' : 'en';
  } catch {
    return 'en';
  }
}

export function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // Private mode: the choice just isn't remembered.
  }
}

export const TEXT = {
  en: {
    switchTo: 'Kiswahili',
    yourNumber: 'Your number',
    for: 'for',
    ahead: (n: number) => (n === 1 ? 'person ahead of you' : 'people ahead of you'),
    youAreNext: 'You are next',
    stayClose: 'Stay close. This page updates by itself.',
    smsWhenTurn: 'We will also text you when it is your turn.',
    nobodyServing: 'Nobody is serving this line right now. Your place is kept.',
    calledTitle: 'It is your turn',
    goTo: 'Please go to',
    done: 'Your visit is finished. Thank you.',
    noShow: 'You were called but were not there. Please speak to the front desk; they can put you back in line.',
    cancelled: 'This ticket was cancelled. Please speak to the front desk if you still need to be seen.',
    notFound: 'This ticket link is not valid.',
    offline: 'No connection. Showing the last update.',
    howWas: 'How was your visit?',
    oneMinute: 'It takes one minute. The clinic sees your answer; your name is not shown.',
    bad: 'Very bad',
    good: 'Very good',
    couldBeBetter: 'What could be better? (optional)',
    comment: 'Anything else? (optional)',
    send: 'Send',
    sending: 'Sending…',
    thanks: 'Thank you for your feedback.',
    feedbackClosed: 'Feedback for this visit has closed.',
    chooseRating: 'Tap a star to rate your visit.',
    joinTitle: 'Get a queue number',
    joinSub: 'Your number and your place in the line show on this phone.',
    phone: 'Phone number (optional)',
    phoneHint: 'Add it to get an SMS when it is your turn. We delete it at the end of the day.',
    getNumber: 'Get my number',
    getting: 'Getting your number…',
    haveTicket: 'You already have a number today.',
    showMine: 'Show my number',
    getAnother: 'Get a new number (for someone else)',
    joinInvalid: 'This queue link is not valid, or the queue is closed. Please ask at the front desk.',
    noSmartphone: 'Someone without a smartphone can get a number at the front desk.',
    tags: {
      WAITING_TIME: 'Waiting time',
      STAFF_ATTITUDE: 'Staff attitude',
      DOCTOR_EXPLANATION: "Doctor's explanation",
      CLEANLINESS: 'Cleanliness',
      DIRECTIONS: 'Knowing where to go',
      PAYMENT: 'Payment',
      OTHER: 'Something else',
    } as Record<string, string>,
  },
  sw: {
    switchTo: 'English',
    yourNumber: 'Namba yako',
    for: 'ya',
    ahead: (n: number) => (n === 1 ? 'mtu yuko mbele yako' : 'watu wako mbele yako'),
    youAreNext: 'Wewe ndiye unayefuata',
    stayClose: 'Kaa karibu. Ukurasa huu unajisasisha wenyewe.',
    smsWhenTurn: 'Tutakutumia SMS pia zamu yako ikifika.',
    nobodyServing: 'Hakuna anayehudumia foleni hii kwa sasa. Nafasi yako imehifadhiwa.',
    calledTitle: 'Ni zamu yako',
    goTo: 'Tafadhali nenda',
    done: 'Ziara yako imekamilika. Asante.',
    noShow: 'Uliitwa lakini haukuwepo. Tafadhali ongea na mapokezi; wanaweza kukurudisha kwenye foleni.',
    cancelled: 'Tiketi hii imefutwa. Tafadhali ongea na mapokezi kama bado unahitaji huduma.',
    notFound: 'Kiungo hiki cha tiketi si sahihi.',
    offline: 'Hakuna mtandao. Inaonyesha taarifa ya mwisho.',
    howWas: 'Ziara yako ilikuwaje?',
    oneMinute: 'Inachukua dakika moja. Kliniki inaona jibu lako; jina lako halionyeshwi.',
    bad: 'Mbaya sana',
    good: 'Nzuri sana',
    couldBeBetter: 'Nini kingeweza kuwa bora? (si lazima)',
    comment: 'Kingine chochote? (si lazima)',
    send: 'Tuma',
    sending: 'Inatuma…',
    thanks: 'Asante kwa maoni yako.',
    feedbackClosed: 'Muda wa kutoa maoni kwa ziara hii umeisha.',
    chooseRating: 'Gusa nyota kutoa alama ya ziara yako.',
    joinTitle: 'Pata namba ya foleni',
    joinSub: 'Namba yako na nafasi yako kwenye foleni itaonekana kwenye simu hii.',
    phone: 'Namba ya simu (si lazima)',
    phoneHint: 'Iweke upate SMS zamu yako ikifika. Tunaifuta mwisho wa siku.',
    getNumber: 'Nipe namba yangu',
    getting: 'Inatafuta namba yako…',
    haveTicket: 'Tayari una namba leo.',
    showMine: 'Onyesha namba yangu',
    getAnother: 'Pata namba mpya (ya mtu mwingine)',
    joinInvalid: 'Kiungo hiki si sahihi, au foleni imefungwa. Tafadhali uliza mapokezi.',
    noSmartphone: 'Asiye na simu janja anaweza kupata namba mapokezi.',
    tags: {
      WAITING_TIME: 'Muda wa kusubiri',
      STAFF_ATTITUDE: 'Tabia ya wafanyakazi',
      DOCTOR_EXPLANATION: 'Maelezo ya daktari',
      CLEANLINESS: 'Usafi',
      DIRECTIONS: 'Kujua pa kwenda',
      PAYMENT: 'Malipo',
      OTHER: 'Kitu kingine',
    } as Record<string, string>,
  },
};
