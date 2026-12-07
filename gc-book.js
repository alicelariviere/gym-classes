/*
 * Glasgow Club booking, run by the Android app on Glasgow Club's own booking
 * page (inside the app's Glasgow Club web view, signed in as Alice). Used for
 * gym check-ins (the next free slot from a time) and classes (one exact time).
 * It taps through the same steps a person would: pick the slot, check the
 * price is £0, book, and confirm. It stops rather than pay.
 * Served with the web app, so it can be fixed without reinstalling.
 * Reports progress and a step log to the app through GymBridge.
 */
async function gymBook(p) {
  if (window.__gymBot === p.jobId) return;
  window.__gymBot = p.jobId;

  var KEY = 'gymBot:' + p.jobId;
  var state = JSON.parse(sessionStorage.getItem(KEY) || '{"phase":"pick","log":[]}');
  var save = function () { sessionStorage.setItem(KEY, JSON.stringify(state)); };
  var post = function (o) { try { window.GymBridge.post(JSON.stringify(o)); } catch (e) { /* not in the app */ } };
  var note = function (step, extra) {
    var entry = { step: step, at: new Date().toTimeString().slice(0, 8), path: location.pathname };
    for (var k in extra || {}) entry[k] = extra[k];
    state.log.push(entry);
    save();
    post({ progress: step });
  };
  var finish = function (o) {
    note('finish', { ok: !!o.ok, reason: o.reason || '' });
    o.done = true;
    o.log = state.log;
    if (state.slot && !o.slot) o.slot = state.slot;
    sessionStorage.removeItem(KEY);
    post(o);
  };

  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var waitFor = async function (fn, ms) {
    var end = Date.now() + (ms || 15000);
    while (Date.now() < end) {
      try { var v = fn(); if (v) return v; } catch (e) { /* keep waiting */ }
      await sleep(300);
    }
    return null;
  };
  var shown = function (el) {
    return !!el && el.getClientRects().length > 0 && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  };
  var text = function (el) { return ((el && (el.innerText || el.value)) || '').replace(/\s+/g, ' ').trim(); };
  var aria = function (el) { return (el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(); };
  var buttons = function () {
    return Array.prototype.slice
      .call(document.querySelectorAll('button, [role="button"], a.btn, input[type="submit"]'))
      .filter(function (b) { return shown(b) && !b.closest('header, nav'); });
  };
  var byText = function (re) { return buttons().find(function (b) { return re.test(text(b)); }); };
  var pageText = function () { return (document.body && document.body.innerText) || ''; };
  var pounds = function (s) {
    var out = [], re = /£\s?(\d+(?:\.\d{1,2})?)/g, m;
    while ((m = re.exec(s || ''))) out.push(parseFloat(m[1]));
    return out;
  };
  var snapshot = function () {
    var h = document.querySelector('h1, h2, h3');
    return {
      heading: h ? text(h) : '',
      buttons: buttons().slice(0, 14).map(function (b) { return text(b) || aria(b); }),
      excerpt: pageText().replace(/\s+/g, ' ').slice(0, 600),
    };
  };

  var SUCCESS = /booking (is )?confirmed|thank you for your (booking|order)|booking reference|successfully booked|you('|’)re booked|order (is )?complete|payment (was )?successful/i;
  var SIGNED_OUT = /do you already have an account|log ?in to (book|continue)|sign in to (book|continue)/i;
  var RESTRICTED = /restriction on this activity|access restricted|not (eligible|permitted)/i;
  var ALREADY = /already (have |got )?(a |an )?(booking|booked)|already booked|you have a booking|existing booking|maximum (number of )?bookings|booking limit|only (book|have) one/i;
  // Glasgow Club's own words, when it says no.
  var reasonLine = function () {
    var lines = pageText().split('\n').map(function (l) { return l.trim(); }).filter(Boolean);
    return lines.find(function (l) { return ALREADY.test(l); })
      || lines.find(function (l) { return /restrict|unable|cannot|can't|sorry|not available|limit|error/i.test(l) && l.length < 200; })
      || '';
  };
  // A slot you're already booked on, as minutes after midnight.
  var bookedSlot = function () {
    var times = Array.prototype.slice.call(document.querySelectorAll('main *')).filter(function (el) {
      return el.children.length === 0 && /^\s*\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}\s*$/.test(el.textContent || '');
    });
    for (var i = 0; i < times.length; i++) {
      var card = times[i];
      for (var up = 0; up < 6 && card && !card.querySelector('button, a'); up++) card = card.parentElement;
      if (!card) continue;
      var t = text(card);
      if (/\bbooked\b|view booking|cancel booking|you('|’)re booked|your booking/i.test(t) && !/book now/i.test(t)) {
        var m = /(\d{1,2}):(\d{2})/.exec(times[i].textContent);
        if (m) return +m[1] * 60 + +m[2];
      }
    }
    return null;
  };
  var maxPrice = typeof p.maxPrice === 'number' ? p.maxPrice : 0;
  var slotEls = []; // the slot list's Book now buttons, so the form's own Book button isn't mistaken for one

  // "at 2:45 PM", "at 2:45 pm", "at 2.45 p.m." or "at 14:45": the phone's language decides.
  var minutesOf = function (s) {
    var m = /at (\d{1,2})[:.](\d{2})(?:\s*([ap])\.?\s?m\.?)?/i.exec(s || '');
    if (!m) return null;
    var h = +m[1];
    if (m[3]) h = (h % 12) + (/p/i.test(m[3]) ? 12 : 0);
    return h * 60 + +m[2];
  };
  // A slot button's start time: from its label, or failing that from its card ("14:45 - 15:15").
  var slotMinutes = function (b) {
    var fromLabel = minutesOf(aria(b));
    if (fromLabel !== null) return fromLabel;
    for (var el = b, up = 0; el && up < 6; el = el.parentElement, up++) {
      var t = /(\d{1,2}):(\d{2})\s*-\s*\d{1,2}:\d{2}/.exec(el.innerText || '');
      if (t) return +t[1] * 60 + +t[2];
    }
    return null;
  };
  var hhmm = function (mins) { return Math.floor(mins / 60) + ':' + String(mins % 60).padStart(2, '0'); };

  try {
    await waitFor(function () { return document.readyState === 'complete'; }, 10000);
    if (/^\/auth\/login/i.test(location.pathname)) return finish({ needsSignIn: true });

    if (SUCCESS.test(pageText()) && state.phase !== 'pick') return finish({ ok: true });

    // 1. Pick the slot: an exact time for a class, or the first free one from a time for the gym.
    if (state.phase === 'pick') {
      var after = new Date(p.after);
      var afterMin = after.getHours() * 60 + after.getMinutes();
      var exact = !!p.exact;
      var slots = await waitFor(function () {
        var list = buttons().filter(function (b) { return /^Book now: for /i.test(aria(b)) || /^book now$/i.test(text(b)); });
        return list.length ? list : null;
      }, 20000);
      // Already booked on a slot that hasn't finished? Then there's nothing to do.
      var nowMin = new Date().getHours() * 60 + new Date().getMinutes();
      var mine = bookedSlot();
      if (!exact && mine !== null && mine + 30 > nowMin) {
        state.slot = hhmm(mine);
        return finish({ ok: true, already: true });
      }
      if (!slots) {
        if (SIGNED_OUT.test(pageText()) || /login|signin|sign-in/i.test(location.href)) return finish({ needsSignIn: true });
        return finish({ ok: false, reason: 'no-slots', message: 'No gym slots to book right now.', snapshot: snapshot() });
      }
      slotEls = slots;
      var times = slots.map(slotMinutes);
      note('slots', { times: times.slice(0, 8).map(function (m) { return m === null ? '?' : hhmm(m); }) });
      if (times.every(function (m) { return m === null; })) {
        return finish({ ok: false, reason: 'stuck', message: "Couldn't read Glasgow Club's slot times.", snapshot: snapshot() });
      }
      var pick = slots.find(function (b, i) {
        var m = times[i];
        return m !== null && (exact ? m === afterMin : m >= afterMin);
      });
      if (!pick) {
        return finish({
          ok: false,
          reason: exact ? 'full' : 'no-slots',
          message: exact ? 'That class can’t be booked now: it may be full.' : 'No free gym slots left today.',
          snapshot: snapshot(),
        });
      }
      state.slot = hhmm(times[slots.indexOf(pick)]);
      state.phase = 'modal';
      note('pick', { slot: state.slot });
      pick.click();
    }

    // 2. The slot form: check it's allowed and free, then book.
    if (state.phase === 'modal') {
      var bookBtn = await waitFor(function () {
        if (SIGNED_OUT.test(pageText())) return 'signed-out';
        if (ALREADY.test(pageText())) return 'already';
        var form = buttons().filter(function (b) {
          return !/^Book now: for/i.test(aria(b)) && slotEls.indexOf(b) < 0; // the form, not the slot list
        });
        return form.find(function (b) { return /^Book .+ for £\s?\d/i.test(aria(b)); })
          || form.find(function (b) { return /^Book( now| for £\s?\d+(\.\d{1,2})?)?$/i.test(text(b)); })
          || null;
      }, 12000);
      if (bookBtn === 'signed-out') return finish({ needsSignIn: true });
      if (bookBtn === 'already' || ALREADY.test(pageText())) {
        return finish({ ok: false, reason: 'already', message: reasonLine() || 'You already have a gym slot booked.', snapshot: snapshot() });
      }
      if (!bookBtn) {
        var t = pageText();
        if (RESTRICTED.test(t)) {
          return finish({ ok: false, reason: 'restricted', message: reasonLine() || 'Glasgow Club has a restriction on this booking.', snapshot: snapshot() });
        }
        return finish({ ok: false, reason: 'stuck', message: reasonLine() || "Glasgow Club didn't offer a Book button.", snapshot: snapshot() });
      }
      var price = pounds(aria(bookBtn) + ' ' + text(bookBtn));
      if (price.length && price[0] > maxPrice) {
        return finish({ ok: false, reason: 'price', message: 'Not booked: Glasgow Club wanted £' + price[0].toFixed(2) + '.', snapshot: snapshot() });
      }
      state.phase = 'checkout';
      note('book', { button: text(bookBtn) });
      bookBtn.click();
      await sleep(1500);
    }

    // 3. Basket and checkout: keep going only while everything is £0.
    if (state.phase === 'checkout') {
      var steps = [
        /^(proceed to )?check ?out$/i,
        /^(continue|next)$/i,
        /^(confirm|complete|place)( (booking|order|and pay))?$/i,
        /^pay( now)?( £\s?0(\.00?)?)?$/i,
        /^book$/i,
      ];
      for (var i = 0; i < 10; i++) {
        var page = pageText();
        if (SUCCESS.test(page)) return finish({ ok: true });
        if (SIGNED_OUT.test(page)) return finish({ needsSignIn: true });
        if (ALREADY.test(page)) return finish({ ok: false, reason: 'already', message: reasonLine() || 'You already have a gym slot booked.', snapshot: snapshot() });
        var amounts = pounds(page);
        var dear = amounts.filter(function (a) { return a > maxPrice; });
        var next = null;
        for (var s = 0; s < steps.length && !next; s++) next = byText(steps[s]);
        if (next) {
          if (dear.length && /pay|confirm|complete|place|book/i.test(text(next))) {
            return finish({ ok: false, reason: 'price', message: 'Stopped before paying: the basket shows £' + dear[0].toFixed(2) + '.', snapshot: snapshot() });
          }
          // Tick any booking terms box, as you would by hand.
          Array.prototype.slice.call(document.querySelectorAll('input[type="checkbox"]')).forEach(function (c) {
            var lab = (c.closest('label') || document.querySelector('label[for="' + c.id + '"]') || {}).innerText || '';
            if (!c.checked && /terms|agree|conditions/i.test(lab)) { c.click(); note('ticked', { label: lab.slice(0, 80) }); }
          });
          note('click', { button: text(next) });
          next.click();
          await sleep(2000);
        } else {
          await sleep(1500);
        }
      }
      return finish({ ok: false, reason: 'stuck', message: 'Got stuck before the booking was confirmed.', snapshot: snapshot() });
    }
  } catch (e) {
    finish({ ok: false, reason: 'error', message: String((e && e.message) || e), snapshot: snapshot() });
  }
}
