/**
 * Glasgow Club (Gladstone Go) gym check-in at Gorbals.
 * Their booking site blocks calls from other sites and sits behind bot
 * protection, so the Android app books through their own page in a web view,
 * signed in on the phone (see lib/native.ts and public/gc-book.js). In a plain
 * browser the app links to that page instead.
 */
import { startOfDay } from '../lib/dates';

const SITE = 'https://glasgowclub.gladstonego.cloud';
const GYM_ACTIVITY = 'S0937';

/** Today's 15-minute gym check-in slots at Gorbals. */
export function glasgowClubGymUrl(day: Date): string {
  return `${SITE}/book/calendar/${GYM_ACTIVITY}?activityDate=${startOfDay(day).toISOString()}`;
}
