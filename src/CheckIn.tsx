import { useCallback, useEffect, useRef, useState } from 'react';
import { currentGymBooking } from './data/glasgowclub';
import { addMinutes, nextGymSlot, time } from './lib/dates';
import { bookGymSlot, inApp, loadMyBookings, type CheckInResult } from './lib/native';

const BOOKED_KEY = 'gym-checkin';
const DETAILS_KEY = 'gym-last-checkin';
const SLOT_MIN = 30;
const APP_DOWNLOAD = 'https://raw.githubusercontent.com/alicelariviere/gym-classes/gh-pages/app/gym.apk';

function savedSlot(): Date | null {
  try {
    const raw = localStorage.getItem(BOOKED_KEY);
    return raw ? new Date(raw) : null;
  } catch {
    return null;
  }
}

/** The whole app: one button that books the next Gorbals gym slot. */
export function CheckIn() {
  const [now, setNow] = useState(() => new Date());
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<CheckInResult | null>(null);
  const [booked, setBooked] = useState<Date | null>(savedSlot);
  const [checking, setChecking] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const remember = (at: Date | null) => {
    setBooked(at);
    try {
      if (at) localStorage.setItem(BOOKED_KEY, at.toISOString());
      else localStorage.removeItem(BOOKED_KEY);
    } catch {
      // The booking stands either way.
    }
  };

  // Glasgow Club's My Bookings is the truth: read it when the app opens or comes back.
  const lastCheck = useRef(0);
  const pendingCheck = useRef<Promise<Date | null | undefined> | null>(null);
  /** Resolves to your current gym slot, null if you have none, or undefined if it couldn't tell. */
  const checkBookings = useCallback((): Promise<Date | null | undefined> => {
    if (!inApp()) return Promise.resolve(undefined);
    if (pendingCheck.current) return pendingCheck.current;
    setChecking(true);
    const job = loadMyBookings()
      .then((list) => {
        if (!list) return undefined;
        lastCheck.current = Date.now();
        const at = currentGymBooking(list, new Date());
        remember(at);
        return at;
      })
      .catch(() => undefined)
      .finally(() => {
        setChecking(false);
        pendingCheck.current = null;
      });
    pendingCheck.current = job;
    return job;
  }, []);

  useEffect(() => {
    const tick = () => setNow(new Date());
    const onShow = () => {
      tick();
      if (document.visibilityState === 'visible' && Date.now() - lastCheck.current > 2 * 60_000) checkBookings();
    };
    checkBookings();
    const t = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', onShow);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [checkBookings]);

  const slot = nextGymSlot(now);
  const active = booked && addMinutes(booked, SLOT_MIN) > now ? booked : null;

  const checkIn = async () => {
    if (busy || active) return;
    if (!inApp()) {
      // In the Android app the bridge should always be there: reload to get it.
      if (/; wv\)/.test(navigator.userAgent)) {
        location.reload();
        return;
      }
      // The website can't book for you, and it shouldn't send you to Glasgow Club's site either.
      setFailed({ ok: false, reason: 'web', message: "This is the website, which can't check you in. Open the Gym app instead." });
      return;
    }
    setBusy(true);
    setFailed(null);
    setNote(null);

    // Make sure you haven't already got a slot (booked here, on their site or at the desk).
    if (pendingCheck.current || Date.now() - lastCheck.current > 2 * 60_000) {
      const existing = await checkBookings();
      if (existing) {
        setNote('You already had this slot booked.');
        setBusy(false);
        return;
      }
    }

    let result: CheckInResult;
    try {
      result = await bookGymSlot(slot);
    } catch (e) {
      result = { ok: false, reason: 'error', message: String((e as Error)?.message ?? e) };
    }
    setBusy(false);
    try {
      localStorage.setItem(DETAILS_KEY, JSON.stringify({ at: new Date().toISOString(), ...result }));
    } catch {
      // Only used for sending details.
    }
    if (result.ok && result.slot) {
      const [h, m] = result.slot.split(':').map(Number);
      const at = new Date(slot);
      at.setHours(h, m, 0, 0);
      remember(at);
      if (result.already) setNote('You already had this slot booked.');
      navigator.vibrate?.(40);
      return;
    }
    // It didn't book. If that's because you're already booked, say so instead of an error.
    const existing = await checkBookings();
    if (existing) setNote('You already had this slot booked.');
    else setFailed(result);
  };

  const sendDetails = () => {
    const text = `Glasgow Club check-in details\n\n${localStorage.getItem(DETAILS_KEY) ?? ''}`;
    if (navigator.share) navigator.share({ title: 'Check-in details', text }).catch(() => {});
    else navigator.clipboard?.writeText(text);
  };

  // The website (in Chrome, or its home-screen shortcut) can't check in, so it doesn't offer to.
  if (!inApp() && !/; wv\)/.test(navigator.userAgent)) {
    return (
      <div className="pt-safe pb-safe flex min-h-full flex-col items-center justify-center gap-6 bg-teal px-8 text-center text-white">
        <span className="font-display text-[44px] uppercase leading-none">Wrong Gym</span>
        <p className="max-w-[320px] text-[17px] leading-relaxed text-white/90">
          This is the website, which can't check you in. If it's on your home screen, remove it: long-press this icon and
          choose Uninstall.
        </p>
        <p className="max-w-[320px] text-[15px] text-white/70">Use the Gym app instead. If you don't have it:</p>
        <a className="rounded-full bg-white px-7 py-4 text-[17px] font-medium text-teal" href={APP_DOWNLOAD}>
          Get the Gym app
        </a>
      </div>
    );
  }

  return (
    <div className="pt-safe pb-safe flex min-h-full flex-col bg-teal px-6 text-white">
      <header className="flex items-center gap-2 pt-5 text-[13px] font-medium text-white/80">
        <span className="relative flex h-1.5 w-1.5">
          <span className="absolute inline-flex h-full w-full rounded-full bg-teal-dot opacity-75 motion-safe:animate-ping" />
          <span className="relative inline-flex h-1.5 w-1.5 rounded-full bg-teal-dot" />
        </span>
        Glasgow Club Gym · Gorbals
      </header>

      <main className="flex flex-1 flex-col items-center justify-center gap-9 pb-16">
        <button
          type="button"
          onClick={checkIn}
          disabled={busy || !!active}
          aria-label={active ? `Checked in for ${time(active)}` : `Check in for the ${time(slot)} slot`}
          className="flex aspect-square w-[min(76vw,320px)] flex-col items-center justify-center gap-2 rounded-full bg-white text-teal shadow-[0_24px_60px_rgba(0,0,0,0.28)] transition-transform duration-150 active:scale-[0.96] disabled:active:scale-100"
        >
          {busy ? (
            <>
              <span className="h-12 w-12 animate-spin rounded-full border-[5px] border-teal/20 border-t-teal" />
              <span className="pt-3 text-[17px] font-medium">{checking ? 'Checking…' : `Booking ${time(slot)}…`}</span>
            </>
          ) : active ? (
            <>
              <svg width="64" height="64" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
              <span className="font-display text-[52px] uppercase leading-none">You're in</span>
            </>
          ) : (
            <>
              <span className="font-display text-[64px] uppercase leading-none">Check in</span>
              <span className="text-[17px] font-medium text-teal/70">{time(slot)} slot</span>
            </>
          )}
        </button>

        <div className="flex min-h-[72px] flex-col items-center gap-3 text-center">
          {active ? (
            <>
              <p className="text-[19px] font-medium">
                {time(active)} to {time(addMinutes(active, SLOT_MIN))}
              </p>
              {note && <p className="text-[14px] text-white/70">{note}</p>}
            </>
          ) : failed ? (
            <>
              <p className="max-w-[300px] text-[16px] text-white/90">{failed.message ?? "Couldn't book the slot."}</p>
              <span className="flex gap-5 text-[14px] font-medium">
                {failed.reason === 'web' && (
                  <a className="underline underline-offset-2" href={APP_DOWNLOAD}>
                    Get the Gym app
                  </a>
                )}
                {failed.reason !== 'web' && (
                  <button type="button" className="underline underline-offset-2" onClick={sendDetails}>
                    Send details
                  </button>
                )}
              </span>
            </>
          ) : (
            <p className="text-[15px] text-white/70">
              {busy ? 'Booking on Glasgow Club' : checking ? 'Checking your bookings…' : 'Books the next free slot, at £0'}
            </p>
          )}
        </div>
      </main>
    </div>
  );
}
