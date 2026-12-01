/**
 * The Android app's Glasgow Club bridge. A check-in loads Glasgow Club's gym
 * page in the app's Glasgow Club web view (signed in on the phone) and runs
 * public/gc-book.js on it. In a browser none of this exists, and the app
 * links to Glasgow Club's page instead.
 */
import { Capacitor, registerPlugin } from '@capacitor/core';
import { glasgowClubBookingsUrl, glasgowClubGymUrl, type GcBooking } from '../data/glasgowclub';

export interface CheckInResult {
  ok?: boolean;
  needsSignIn?: boolean;
  /** "14:45": the slot that was booked or tried. */
  slot?: string;
  /** You were already booked on this slot, so nothing new was booked. */
  already?: boolean;
  reason?: 'restricted' | 'price' | 'no-slots' | 'full' | 'stuck' | 'timeout' | 'error' | 'cancelled' | string;
  message?: string;
  log?: unknown[];
  snapshot?: unknown;
}

interface JobResult extends CheckInResult {
  bookings?: GcBooking[];
  already?: boolean;
}

export interface LoginStatus {
  saved: boolean;
  email?: string;
}

interface GlasgowClubPlugin {
  book(options: {
    url: string;
    script: string;
    params: string;
    watch?: boolean;
    title?: string;
    interactive?: boolean;
  }): Promise<JobResult>;
  showSite(options?: { url?: string; title?: string }): Promise<void>;
  // App 1.2 and later: signs in by itself with a login saved on the phone.
  loginStatus(): Promise<LoginStatus>;
  setupLogin(): Promise<LoginStatus>;
  forgetLogin(): Promise<LoginStatus>;
}

const GlasgowClub = registerPlugin<GlasgowClubPlugin>('GlasgowClub');

export const inApp = () => Capacitor.isNativePlatform();

// One Glasgow Club job at a time: they share one web view.
let chain: Promise<unknown> = Promise.resolve();
function queue<T>(job: () => Promise<T>): Promise<T> {
  const next = chain.then(job, job);
  chain = next.catch(() => undefined);
  return next;
}

// The latest scripts live on the website, so fixes reach the app without a reinstall.
// The copy built into the app is the fallback if the website can't be reached.
const LIVE = 'https://alicelariviere.github.io/gym-classes/';
async function loadScript(file: string): Promise<string> {
  try {
    const r = await fetch(`${LIVE}${file}?v=${Date.now()}`, { cache: 'no-store' });
    if (r.ok) return await r.text();
  } catch {
    // Offline or blocked: use the built-in copy.
  }
  return fetch(`./${file}`).then((r) => r.text());
}

async function run(
  file: string,
  url: string,
  params: Record<string, unknown>,
  title?: string,
  interactive = true,
): Promise<JobResult> {
  const script = await loadScript(file);
  return GlasgowClub.book({ url, script, params: JSON.stringify({ jobId: `j${Date.now()}`, ...params }), title, interactive });
}

/** App 1.2+ signs in by itself; 1.1 doesn't have loginStatus. */
let silentSignIn: Promise<boolean> | null = null;
function canSignInSilently(): Promise<boolean> {
  silentSignIn ??= GlasgowClub.loginStatus().then(
    () => true,
    () => false,
  );
  return silentSignIn;
}

/** Runs a job. The app signs in by itself; older versions show Glasgow Club's login instead. */
async function withSignIn(url: string, job: () => Promise<JobResult>): Promise<JobResult> {
  let result = await job();
  if (result.needsSignIn && !(await canSignInSilently())) {
    await GlasgowClub.showSite({ url, title: 'Sign in to Glasgow Club, then tap Done' });
    result = await job();
  }
  return result;
}

/** Books the first free gym slot at or after `slot`, at £0. */
export function bookGymSlot(slot: Date): Promise<CheckInResult> {
  const url = glasgowClubGymUrl(slot);
  return queue(() => withSignIn(url, () => run('gc-book.js', url, { after: slot.toISOString(), maxPrice: 0 }, 'Booking your gym slot…')));
}

/**
 * Your upcoming Glasgow Club bookings, or null if they couldn't be read.
 * Signs in by itself with the saved login, but never asks for it.
 */
export async function loadMyBookings(): Promise<GcBooking[] | null> {
  const r = await queue(() => run('gc-mybookings.js', glasgowClubBookingsUrl, {}, 'Checking your bookings…', false));
  return r.ok && r.bookings ? r.bookings : null;
}

/** Shows the Glasgow Club page where the last job stopped. */
export function showGlasgowClub() {
  return GlasgowClub.showSite({ title: 'Glasgow Club' });
}

/** The saved Glasgow Club login (email only), or null in a browser or an older app. */
export async function loginStatus(): Promise<LoginStatus | null> {
  if (!inApp() || !(await canSignInSilently())) return null;
  return GlasgowClub.loginStatus();
}

/** Asks for the Glasgow Club login in a box on the phone and saves it there. */
export function changeLogin(): Promise<LoginStatus> {
  return GlasgowClub.setupLogin();
}

/** Removes the saved login and signs the app out of Glasgow Club. */
export function forgetLogin(): Promise<LoginStatus> {
  return GlasgowClub.forgetLogin();
}
