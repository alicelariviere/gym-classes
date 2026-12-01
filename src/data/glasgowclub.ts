/**
 * Glasgow Club (Gladstone Go) gym check-in at Gorbals.
 * Their booking site blocks calls from other sites and sits behind bot
 * protection, so the Android app books through their own page in a web view,
 * signed in on the phone (see lib/native.ts and public/gc-book.js). In a plain
 * browser the app links to that page instead.
 */
import { startOfDay } from '../lib/dates';

const SITE = 'https://glasgowclub.gladstonego.cloud';
const SLOT_MIN = 30;
const GYM_ACTIVITY = 'S0937';

/** Today's 15-minute gym check-in slots at Gorbals. */
export function glasgowClubGymUrl(day: Date): string {
  return `${SITE}/book/calendar/${GYM_ACTIVITY}?activityDate=${startOfDay(day).toISOString()}`;
}

/** Your bookings, where the app checks what you've already got. */
export const glasgowClubBookingsUrl = `${SITE}/account/bookings`;

/** A booking as the My Bookings reader (public/gc-mybookings.js) reports it. */
export interface GcBooking {
  title: string;
  start: string;
  place: string;
  ref: string;
}

/** Today's gym slot you're booked on that hasn't finished yet, if any. */
export function currentGymBooking(bookings: GcBooking[], now: Date): Date | null {
  const today = startOfDay(now).getTime();
  const mine = bookings
    .filter((b) => /gym session/i.test(b.title) || /check-in/i.test(b.place))
    .map((b) => new Date(b.start))
    .filter((d) => startOfDay(d).getTime() === today && d.getTime() + SLOT_MIN * 60_000 > now.getTime())
    .sort((a, b) => a.getTime() - b.getTime());
  return mine[0] ?? null;
}
