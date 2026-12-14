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
    comment: 'Anything else? (optional)',
    send: 'Send',
    sending: 'Sending…',
    thanks: 'Thank you for your feedback.',
    addMore: 'Add more feedback',
    addMoreHint: 'Something else you remembered, or more detail? You can add it once, up to 7 days after your visit.',
    addMoreLabel: 'What would you like to add?',
    addMoreSend: 'Send what I added',
    addMoreEmpty: 'Write what you would like to add.',
    addMoreThanks: 'Thank you. What you added has been sent to the clinic.',
    feedbackClosed: 'Feedback for this visit has closed.',
    chooseRating: 'Tap a star to rate your visit overall.',
    roomsTitle: 'How was each part of your visit?',
    roomsHint: 'Tap the stars for each place you went. You can skip any.',
    wentWell: 'What went well?',
    couldBeBetterShort: 'What could be better?',
    overallTitle: 'Overall, how was your visit?',
    gotHelp: 'Did you get the help you came for?',
    yes: 'Yes',
    partly: 'Partly',
    no: 'No',
    recommend: 'How likely are you to recommend this clinic to family or friends?',
    notLikely: '0 = not likely',
    veryLikely: '10 = very likely',
    stars: (n: number) => `${n} of 5`,
    aspects: {} as Record<string, string>,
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
    // Check in from home
    remoteTitle: 'Check in from home',
    remoteSub: 'Keep your place in the line before you leave home. We send your number by SMS.',
    remotePhone: 'Your phone number',
    remotePhoneHint: 'Safaricom numbers for now. We delete it at the end of the day.',
    remoteTravel: 'How long does it take you to get to the clinic?',
    minutes: (n: number) => (n >= 60 ? (n === 60 ? '1 hour' : `${n / 60} hours`) : `${n} min`),
    remoteHow: 'We text you when to leave. When you arrive, scan the QR poster at the entrance: you are called only after that. If your turn comes and you are not there, you have 10 minutes.',
    remoteSend: 'Check me in',
    remoteSending: 'Checking you in…',
    remoteDoneTitle: 'You are checked in',
    remoteDone: (number: string, phone: string) => `Your number is ${number}. We sent an SMS with your link to ${phone}. Open it to follow the line.`,
    remoteClosed: (opens: string, closes: string) => `Checking in from home is open from ${opens} to ${closes}. You can still take a number at the clinic.`,
    remoteFull: 'Checking in from home is full for today. You can still take a number at the clinic.',
    remoteInvalid: 'Checking in from home is not open for this clinic. Please take a number at the clinic.',
    onTheWay: 'Checked in from home',
    aboutMinutes: (n: number) => (n <= 0 ? 'Your turn is close.' : `About ${n} min until your turn.`),
    textWhenLeave: 'We will text you when to leave.',
    leaveNow: 'Please leave for the clinic now.',
    yourTurnCome: 'It is your turn. Come now.',
    arriveBy: (time: string) => `Arrive and scan the poster by ${time}, or your place is given up.`,
    scanOnArrival: 'When you arrive, scan the QR poster at the entrance. You are called only after that.',
    arrivedWelcome: 'Welcome. You are checked in at the clinic.',
    remoteEnded: 'This ticket ended because you did not arrive within 10 minutes of your turn. Please take a new number at the clinic.',
    fromHomeQ: 'Checked in from home?',
    fromHomeHint: 'Enter the phone number you checked in with.',
    imHere: 'I am here',
    noRemoteTicket: 'We could not find a ticket from home for that number today.',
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
    comment: 'Kingine chochote? (si lazima)',
    send: 'Tuma',
    sending: 'Inatuma…',
    thanks: 'Asante kwa maoni yako.',
    addMore: 'Ongeza maoni zaidi',
    addMoreHint: 'Kuna kitu kingine ulichokumbuka, au maelezo zaidi? Unaweza kuongeza mara moja, hadi siku 7 baada ya ziara yako.',
    addMoreLabel: 'Ungependa kuongeza nini?',
    addMoreSend: 'Tuma nilichoongeza',
    addMoreEmpty: 'Andika unachotaka kuongeza.',
    addMoreThanks: 'Asante. Ulichoongeza kimetumwa kwa kliniki.',
    feedbackClosed: 'Muda wa kutoa maoni kwa ziara hii umeisha.',
    chooseRating: 'Gusa nyota kutoa alama ya ziara yako kwa ujumla.',
    roomsTitle: 'Kila sehemu ya ziara yako ilikuwaje?',
    roomsHint: 'Gusa nyota kwa kila sehemu uliyoenda. Unaweza kuruka yoyote.',
    wentWell: 'Nini kilienda vizuri?',
    couldBeBetterShort: 'Nini kingeweza kuwa bora?',
    overallTitle: 'Kwa ujumla, ziara yako ilikuwaje?',
    gotHelp: 'Ulipata msaada uliokuja kutafuta?',
    yes: 'Ndiyo',
    partly: 'Kiasi',
    no: 'Hapana',
    recommend: 'Kuna uwezekano gani utapendekeza kliniki hii kwa familia au marafiki?',
    notLikely: '0 = si rahisi',
    veryLikely: '10 = kwa hakika',
    stars: (n: number) => `${n} kati ya 5`,
    aspects: {
      WAIT: 'Muda wa kusubiri',
      WELCOME: 'Jinsi nilivyopokelewa',
      DIRECTIONS: 'Kujua pa kwenda',
      RESPECT: 'Heshima na adabu',
      CLEAN: 'Usafi',
      GENTLE: 'Kushughulikiwa kwa upole',
      PRIVACY: 'Faragha',
      LISTENED: 'Kunisikiliza',
      EXPLAINED: 'Maelezo wazi',
      TIME_GIVEN: 'Muda niliopewa',
      RESULTS_TIME: 'Muda wa kupata majibu',
      MEDICINE_AVAILABLE: 'Upatikanaji wa dawa',
      HOW_TO_TAKE: 'Jinsi ya kutumia dawa',
      BILL_CLEAR: 'Bili iliyo wazi',
      PAYMENT_OPTIONS: 'Njia za kulipa',
    } as Record<string, string>,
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
    remoteTitle: 'Jisajili ukiwa nyumbani',
    remoteSub: 'Shikilia nafasi yako kwenye foleni kabla ya kutoka nyumbani. Tunakutumia namba yako kwa SMS.',
    remotePhone: 'Namba yako ya simu',
    remotePhoneHint: 'Namba za Safaricom kwa sasa. Tunaifuta mwisho wa siku.',
    remoteTravel: 'Unachukua muda gani kufika kliniki?',
    minutes: (n: number) => (n >= 60 ? (n === 60 ? 'saa 1' : `saa ${n / 60}`) : `dakika ${n}`),
    remoteHow: 'Tutakutumia SMS wakati wa kuondoka. Ukifika, skani bango la QR mlangoni: utaitwa baada ya hapo tu. Zamu yako ikifika na haupo, una dakika 10.',
    remoteSend: 'Nisajili',
    remoteSending: 'Inakusajili…',
    remoteDoneTitle: 'Umesajiliwa',
    remoteDone: (number: string, phone: string) => `Namba yako ni ${number}. Tumetuma SMS yenye kiungo chako kwa ${phone}. Kifungue ufuatilie foleni.`,
    remoteClosed: (opens: string, closes: string) => `Kujisajili ukiwa nyumbani kuko wazi kuanzia ${opens} hadi ${closes}. Bado unaweza kupata namba kliniki.`,
    remoteFull: 'Nafasi za kujisajili ukiwa nyumbani zimejaa leo. Bado unaweza kupata namba kliniki.',
    remoteInvalid: 'Kujisajili ukiwa nyumbani hakupo kwa kliniki hii. Tafadhali pata namba kliniki.',
    onTheWay: 'Umejisajili ukiwa nyumbani',
    aboutMinutes: (n: number) => (n <= 0 ? 'Zamu yako iko karibu.' : `Takriban dakika ${n} hadi zamu yako.`),
    textWhenLeave: 'Tutakutumia SMS wakati wa kuondoka.',
    leaveNow: 'Tafadhali ondoka kuja kliniki sasa.',
    yourTurnCome: 'Ni zamu yako. Njoo sasa.',
    arriveBy: (time: string) => `Fika na skani bango kabla ya ${time}, la sivyo nafasi yako itapotea.`,
    scanOnArrival: 'Ukifika, skani bango la QR mlangoni. Utaitwa baada ya hapo tu.',
    arrivedWelcome: 'Karibu. Umesajiliwa kuwa umefika kliniki.',
    remoteEnded: 'Tiketi hii imeisha kwa sababu haukufika ndani ya dakika 10 za zamu yako. Tafadhali pata namba mpya kliniki.',
    fromHomeQ: 'Ulijisajili ukiwa nyumbani?',
    fromHomeHint: 'Weka namba ya simu uliyojisajili nayo.',
    imHere: 'Nimefika',
    noRemoteTicket: 'Hatukupata tiketi ya nyumbani kwa namba hiyo leo.',
  },
};

/** The ticket taken from home, remembered on this phone so scanning the poster checks the patient in. */
const REMOTE_KEY = 'acisi-qms-remote';

function kenyaDay(): string {
  return new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
}

export function rememberRemoteTicket(code: string): void {
  try {
    localStorage.setItem(REMOTE_KEY, JSON.stringify({ code, day: kenyaDay() }));
  } catch {
    // Not remembered: the "Checked in from home?" box on the poster page still works.
  }
}

export function remoteTicketOnThisPhone(): string | null {
  try {
    const raw = localStorage.getItem(REMOTE_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { code: string; day: string };
    return saved.day === kenyaDay() ? saved.code : null;
  } catch {
    return null;
  }
}

export function forgetRemoteTicket(): void {
  try {
    localStorage.removeItem(REMOTE_KEY);
  } catch {
    // Nothing to forget.
  }
}
