'use strict';
// "Go to" guidance + dead reckoning (DR) when GPS is degraded. Loaded after nav.js.
// Uses: S, cfg, DEFAULTS, saveCfg, NAV, FIELDS, tasFor, steer, distBrg, destPoint, KT, FT, NMI, p3, ageStr, esc, rad, deg, mean, pad, log, showMsg, $

const GD = {
  target: null, attached: false,
  comp: { h: null, at: 0, acc: null, flat: true, sx: 0, sy: 0 },
  cOffH: 0, cOffT: 0, offN: 0,        // compass offsets learned from GPS while it is good (heading / track)
  hist: [], good: null, dr: null, frozen: null, lastRender: 0, cruiseOk: false,
  userTas: null,                       // speed (kt, airspeed) set by the pilot; null = automatic
  chist: []                            // recent compass headings [time, magnetic heading], used to catch up after a late DR start
};
try {
  const t = JSON.parse(localStorage.getItem('gpswatch.target') || 'null');
  if (t && isFinite(t.lat) && isFinite(t.lon)) GD.target = t;
} catch (e) {}

const w360 = x => ((x % 360) + 360) % 360;
const angDiff = d => ((d % 360) + 540) % 360 - 180;
const hasVar = () => cfg.magVar != null && !isNaN(cfg.magVar);
const toTrue = m => w360(m + (hasVar() ? cfg.magVar : 0));      // magnetic -> true (variation east positive)
const useMag = () => cfg.hdgRef === 'M' && hasVar();             // headings shown as magnetic only if chosen in set-up AND variation is set
const toMagIf = tr => useMag() ? w360(tr - cfg.magVar) : tr;
const unitCh = () => useMag() ? 'M' : 'T';
const hhmm = d => pad(d.getHours()) + ':' + pad(d.getMinutes());
const fmtMin = m => m < 1 ? '<1 min' : m < 60 ? Math.round(m) + ' min' : Math.floor(m / 60) + 'h' + pad(Math.round(m % 60));
const cruiseTasNow = () => tasFor('cruise', (GD.good && GD.good.alt != null ? GD.good.alt : (S.last && S.last.alt)) != null
  ? (GD.good && GD.good.alt != null ? GD.good.alt : S.last.alt) * FT : null);
// the airspeed in use: the pilot's own setting if there is one, otherwise stored cruise
const tasNow = () => GD.userTas != null ? GD.userTas : cruiseTasNow();

// ---------- target ----------
function saveTarget() { try { localStorage.setItem('gpswatch.target', JSON.stringify(GD.target)); } catch (e) {} }
function setTarget(f) {
  GD.target = { id: f.id || '', n: f.n, lat: f.lat, lon: f.lon, e: f.e, fr: f.fr || '', frs: f.frs || null, cat: f.cat || '' };
  saveTarget(); startCompass(); log('Going to ' + afShort(f));
  renderGuide(Date.now()); navRender();
  if (typeof onTargetSet === 'function') onTargetSet();
}
function cancelTarget() { GD.target = null; saveTarget(); log('Go-to cancelled'); renderGuide(Date.now()); navRender(); }

// ---------- compass (phone flat, top of phone pointing forward) ----------
const compassOk = now => GD.comp.h != null && now - GD.comp.at < 2500 && GD.comp.flat;

function onOri(e) {
  let h = null, acc = null;
  if (e.webkitCompassHeading != null && !isNaN(e.webkitCompassHeading)) { h = e.webkitCompassHeading; acc = e.webkitCompassAccuracy; }
  else if ((e.absolute === true || e.type === 'deviceorientationabsolute') && e.alpha != null) h = w360(360 - e.alpha);
  if (h == null) return;
  const c = GD.comp, now = Date.now(), r = rad(h);
  c.flat = e.beta == null || (Math.abs(e.beta) < 30 && Math.abs(e.gamma) < 30);
  if (c.h == null || now - c.at > 2500) { c.sx = Math.cos(r); c.sy = Math.sin(r); }
  else { c.sx += 0.25 * (Math.cos(r) - c.sx); c.sy += 0.25 * (Math.sin(r) - c.sy); }
  c.h = w360(deg(Math.atan2(c.sy, c.sx))); c.at = now; c.acc = acc;
  if (GD.target && now - GD.lastRender > 250) renderGuide(now);
}

function attachCompass() {
  if (GD.attached) return;
  GD.attached = true;
  window.addEventListener('deviceorientationabsolute', onOri, true);
  window.addEventListener('deviceorientation', onOri, true);
}
// iPhones need a tap to grant motion access; other phones just start sending data once listeners are attached.
function startCompass() {
  attachCompass();
  try {
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      DeviceOrientationEvent.requestPermission()
        .then(r => { if (r !== 'granted' && GD.comp.h == null) $('gMsg').textContent = 'Compass permission was refused (iPhone: Settings > Safari > Motion & Orientation Access).'; })
        .catch(() => {});
    }
  } catch (err) {}
  setTimeout(() => { if (GD.comp.h == null) $('gMsg').textContent = 'No compass data from this phone or browser. Guidance will use GPS track and last heading only.'; else $('gMsg').textContent = ''; }, 4000);
}

// ---------- measured speed / track ----------
function measured(t) {
  const a = GD.hist.filter(h => h.t <= t && t - h.t <= 10000);
  if (!a.length) return null;
  const ge = mean(a.map(h => h.gs * Math.sin(rad(h.trk)))), gn = mean(a.map(h => h.gs * Math.cos(rad(h.trk))));
  return { gs: Math.hypot(ge, gn), trk: w360(deg(Math.atan2(ge, gn))) };
}

function guideReset() {
  GD.hist = []; GD.good = null; GD.dr = null; GD.frozen = null;
  GD.cOffH = 0; GD.cOffT = 0; GD.offN = 0; GD.cruiseOk = false; GD.userTas = null; GD.chist = [];
  S.sim = false; S.truth = null;
  const b = $('btnSim'); if (b) { b.textContent = 'Simulate GPS loss'; b.classList.remove('stop'); }
}

function guideOnFix(p, now) {
  const c = p.coords;
  if (c.accuracy <= cfg.poorAcc) GD.good = { lat: c.latitude, lon: c.longitude, at: now, alt: c.altitude };
  if (c.speed != null && c.speed * KT >= 1 && c.heading != null && !isNaN(c.heading)) {
    GD.hist.push({ t: now, gs: c.speed * KT, trk: c.heading });
    while (GD.hist.length && now - GD.hist[0].t > 60000) GD.hist.shift();
  }
}

// ---------- dead reckoning ----------
// Reasonableness: the stored cruise speed is only used for dead reckoning if the ground speed measured at the moment GPS was
// lost was at least CRUISE_FRAC of cruise TAS (so it was plausibly cruising, whatever the wind), or the pilot has confirmed it.
// A fast moment earlier in the session no longer counts. Otherwise the last measured speed is used.
const CRUISE_FRAC = 0.6;
const MPH = 1.15078;
const ktMph = x => `${Math.round(x)}\u00a0kt (${Math.round(x * MPH)}\u00a0mph)`;
const userSpd = () => GD.userTas != null;
const cruiseTrusted = () => cfg.drMode === 'cruise' && !!GD.dr && (GD.cruiseOk || GD.dr.plaus);
const drUsesMeasured = () => !userSpd() && (cfg.drMode === 'measured' || !cruiseTrusted());
// true when guidance is working from measured speed (chosen, or forced during dead reckoning because cruise is not plausible).
// A speed set by the pilot overrides both.
const speedMeasured = () => !userSpd() && (cfg.drMode === 'measured' || (!!GD.dr && !cruiseTrusted()));
// ground speed currently measured (or frozen at GPS loss while dead reckoning)
function measuredGsNow(now) {
  const dr = GD.dr;
  if (dr) return dr.v ? dr.v.gs : (GD.frozen && GD.frozen.gs != null ? GD.frozen.gs : null);
  const m = measured(now);
  return m ? m.gs : (S.last && S.last.spd != null ? S.last.spd * KT : null);
}

// compass heading (magnetic) recorded closest to time t, if one was taken within 3 s
function compAt(t) {
  const a = GD.chist; let best = null, bd = 3000;
  for (let i = a.length - 1; i >= 0; i--) { const dd = Math.abs(a[i][0] - t); if (dd < bd) { bd = dd; best = a[i][1]; } if (a[i][0] < t - 3000) break; }
  return best;
}

function drVel(now, hm) {
  const f = GD.frozen, ok = hm != null || compassOk(now), w = NAV.wind, tas = tasNow(), cH = hm != null ? hm : GD.comp.h;
  if (drUsesMeasured()) {
    if (!f || f.gs == null) return null;
    let trk, src;
    if (ok) { trk = w360(toTrue(cH) + GD.cOffT); src = 'compass + last measured speed'; }
    else if (f.trk != null) { trk = f.trk; src = 'last track + last measured speed'; }
    else return null;
    return { e: f.gs * Math.sin(rad(trk)), n: f.gs * Math.cos(rad(trk)), gs: f.gs, trk, src };
  }
  let hdg, src;
  if (ok) { hdg = w360(toTrue(cH) + GD.cOffH); src = 'compass'; }
  else if (f && f.trk != null) { const st = steer(f.trk, tas, w); hdg = st ? st.hdg : f.trk; src = 'last heading'; }
  else if (f && f.hdg != null) { hdg = f.hdg; src = 'last heading'; }
  else return null;
  const e = tas * Math.sin(rad(hdg)) + (w ? w.e : 0), n = tas * Math.cos(rad(hdg)) + (w ? w.n : 0);
  return { e, n, gs: Math.hypot(e, n), trk: w360(deg(Math.atan2(e, n))), hdg,
    src: `${src} + ${userSpd() ? 'your set speed' : 'cruise'} ${Math.round(tas)} kt TAS + ${w ? 'wind ' + p3(w.from) + '/' + Math.round(w.spd) : 'no wind estimate (assumed calm)'}` };
}

function drStep(dt, now, hm) {
  const d = GD.dr, v = drVel(now, hm);
  if (!v) { d.noData = true; d.tAt = now; return; }
  d.noData = false;
  const dm = Math.hypot(v.e, v.n) / KT * dt;
  const [la, lo] = destPoint(d.lat, d.lon, w360(deg(Math.atan2(v.e, v.n))), dm);
  d.lat = la; d.lon = lo; d.dist += dm / NMI; d.v = v; d.tAt = now;
  const tl = d.trail[d.trail.length - 1];
  if (!tl || distBrg(tl[0], tl[1], la, lo).nm >= 0.05) { d.trail.push([la, lo]); if (d.trail.length > 600) d.trail.shift(); }
}

function drActivate(now) {
  const a = GD.good || (S.last ? { lat: S.last.lat, lon: S.last.lon, at: S.last.at, alt: S.last.alt } : null);
  if (!a) return;
  const m = measured(a.at), w = NAV.wind;
  const trk = m ? m.trk : (S.last && S.last.hdg != null && !isNaN(S.last.hdg) && S.last.spd > 0.5 ? S.last.hdg : null);
  const gs = m ? m.gs : (S.last && S.last.spd != null ? S.last.spd * KT : null);
  let hdg = trk;
  if (trk != null) { const st = steer(trk, tasNow(), w); if (st) hdg = st.hdg; }
  GD.frozen = { gs, trk, hdg };
  const tas = cruiseTasNow(), plaus = gs != null && gs >= CRUISE_FRAC * tas;
  GD.dr = { lat: a.lat, lon: a.lon, t0: a.at, tAt: a.at, act: now, nextTip: now + 60000, tipN: 0, dist: 0, v: null, noData: false, trail: [[a.lat, a.lon]], plaus, gs0: gs };
  const cu = drCatchUp(a, now);
  const gsTxt = gs != null ? ktMph(gs) : 'unknown';
  const basis = userSpd() ? `speed set by pilot: ${ktMph(GD.userTas)} TAS` : cfg.drMode === 'measured' ? `speed source set to last measured: using ${gsTxt}`
    : plaus ? `ground speed at GPS loss ${gsTxt} is consistent with cruise: using stored cruise ${ktMph(tas)} TAS + wind`
    : `ground speed at GPS loss ${gsTxt} is below ${ktMph(CRUISE_FRAC * tas)} (${Math.round(CRUISE_FRAC * 100)}% of cruise): using last measured speed, NOT cruise`;
  log('Dead reckoning started: ' + basis);
  S.drNotes.push('DR speed: ' + basis);
  const delay = Math.max(0, (now - a.at) / 1000);
  const cuTxt = `DR launched ${delay.toFixed(0)} s after the last good fix` + (delay >= 2 ? `; the gap was flown ${cu.how}` : '');
  log(cuTxt); S.drNotes.push(cuTxt);
  if (S.drMarks) S.drMarks.push([now, GD.dr.lat, GD.dr.lon, cuTxt]);
}

// DR cannot start the instant the last fix was taken. The gap since that fix is flown retrospectively second by second,
// using the compass headings recorded at the time where there are any (else the current heading), and every point is logged,
// so the saved DR track starts at the last good fix instead of jumping ahead in one straight line.
function drCatchUp(a, now) {
  const d = GD.dr, t0 = Math.max(a.at, now - 3600000);
  const log1 = (t, h) => { if (S.running) S.drTrack.push([t, d.lat, d.lon, null, null, d.v && d.v.hdg != null ? d.v.hdg : (h != null ? Math.round(toTrue(h)) : null), 0]); };
  if (S.running) S.drTrack.push([a.at, a.lat, a.lon, null, null, null, 0]);
  let fromHist = 0, fromNow = 0;
  for (let t = t0; t < now; t += 1000) {
    const dt = Math.min(1000, now - t), te = t + dt, h = compAt(t + dt / 2);
    if (h != null) fromHist++; else fromNow++;
    drStep(dt / 1000, te, h);
    if (te - (S.drTrack.length ? S.drTrack[S.drTrack.length - 1][0] : 0) >= 1000) log1(te, h);
  }
  d.tAt = now;
  return { how: fromHist && !fromNow ? 'on the recorded compass headings' : fromHist ? 'partly on recorded compass headings, partly on the current heading' : 'on the current heading (no earlier compass record)' };
}

function drCurrent(now) {
  const d = GD.dr;
  return d ? { lat: d.lat, lon: d.lon, dt: (now - d.t0) / 1000, unc: 0.3 + 0.1 * d.dist, trk: d.v && d.v.trk != null ? d.v.trk : (GD.frozen && GD.frozen.trk != null ? GD.frozen.trk : null) } : null;
}

function drEstimate() {
  const d = GD.dr, now = Date.now();
  if (!d) return null;
  const unconfirmed = cfg.drMode === 'cruise' && !cruiseTrusted() && !userSpd();
  let note = d.noData
    ? 'No heading data for dead reckoning: enable the compass, or fly on and use the last known position.'
    : `Dead reckoning for ${ageStr((now - d.t0) / 1000)}: ${d.v ? d.v.src : ''}. About ${d.dist.toFixed(1)} nm since the last good fix; position uncertain by roughly ±${(0.3 + 0.1 * d.dist).toFixed(1)} nm (rule of thumb only).`;
  if (unconfirmed) note += ` Ground speed when GPS was lost (${d.gs0 != null ? ktMph(d.gs0) : 'unknown'}) was below ${Math.round(CRUISE_FRAC * 100)}% of cruise, so the last measured speed is used, not your cruise speed. Confirm below if you really are flying at cruise speed.`;
  if (S.sim && S.truth) note += ` TEST: real GPS is ${distBrg(d.lat, d.lon, S.truth.lat, S.truth.lon).nm.toFixed(2)} nm from this estimate.`;
  return { lat: d.lat, lon: d.lon, note, t0: d.t0 };
}

// after the phone was away (call, other app, screen off): carry the dead-reckoned position forward at the last velocity
// the DR-speed confirmation button (shown only when cruise speed is selected but no flying speed has been seen)
function drConfirmUi() {
  const b = $('drConfirm'); if (!b) return;
  const need = !!GD.dr && cfg.drMode === 'cruise' && !cruiseTrusted() && !userSpd();
  b.style.display = need ? '' : 'none';
  if (need) b.textContent = `Confirm: use cruise speed ${Math.round(cruiseTasNow())} kt TAS for dead reckoning`;
}
$('drConfirm').addEventListener('click', () => { GD.cruiseOk = true; log('Cruise speed confirmed for dead reckoning'); drConfirmUi(); });

function guideResume(sec) { if (GD.dr && sec > 2) drStep(Math.min(3600, sec), Date.now()); }

// ---------- 1 Hz tick ----------
// one predicted point per second while dead reckoning is running (with the real position too, in a simulation)
function drLog(now) {
  const d = GD.dr; if (!d || !S.running) return;
  const last = S.drTrack[S.drTrack.length - 1];
  if (last && now - last[0] < 1000) return;      // (a point is kept even when there is no heading data: the position just holds)
  const hdg = d.v && d.v.hdg != null ? d.v.hdg : null;
  S.drTrack.push([now, d.lat, d.lon, S.sim && S.truth ? S.truth.lat : null, S.sim && S.truth ? S.truth.lon : null, hdg, 0]);
}

function guideTick() {
  const now = Date.now();
  const gap = S.lastFixAt ? (now - Math.max(S.lastFixAt, S.resumedAt || 0)) / 1000 : (S.running ? (now - S.startedAt) / 1000 : 0);
  const degraded = !!(S.running && S.last && (S.level >= 2 || gap >= cfg.warnGap || S.sim));   // a simulated loss starts DR at once
  if (degraded) {
    if (!GD.dr) drActivate(now);
    else drStep(Math.min(10, (now - GD.dr.tAt) / 1000), now);
    drLog(now);
  } else {
    if (GD.dr) {
      const L = S.last, j = L ? distBrg(GD.dr.lat, GD.dr.lon, L.lat, L.lon) : null;
      const mins = (now - GD.dr.t0) / 60000;
      const msg = j ? `Dead reckoning ended (GPS back): the estimate was ${j.nm.toFixed(2)} nm from the GPS fix after ${mins.toFixed(1)} min` : 'Dead reckoning ended (GPS back)';
      log(msg); S.drNotes.push(msg);
      if (L) S.drTrack.push([now, L.lat, L.lon, L.lat, L.lon, null, 1]);   // final point = the real fix: the "jump"
      GD.dr = null; GD.cruiseOk = false; hideTip();
    }
    // learn how the phone compass relates to GPS while GPS is good
    if (S.running && compassOk(now)) {
      const m = measured(now);
      if (m && m.gs >= 8) {
        const compT = toTrue(GD.comp.h), w = NAV.wind;
        const dT = angDiff(m.trk - compT);
        const st = m.gs >= 20 ? steer(m.trk, tasNow(), w) : null;
        const dH = angDiff((st ? st.hdg : m.trk) - compT);
        if (GD.offN === 0) { GD.cOffT = dT; GD.cOffH = dH; }
        else { GD.cOffT = w360(GD.cOffT + 0.05 * angDiff(dT - GD.cOffT)); GD.cOffH = w360(GD.cOffH + 0.05 * angDiff(dH - GD.cOffH)); }
        GD.cOffT = angDiff(GD.cOffT); GD.cOffH = angDiff(GD.cOffH);
        GD.offN++;
      }
    }
  }
  // compass record (for catching up a late DR start)
  if (S.running && compassOk(now)) { GD.chist.push([now, GD.comp.h]); while (GD.chist.length && now - GD.chist[0][0] > 300000) GD.chist.shift(); }
  drTips(now);
  drConfirmUi();
  renderGuide(now);
}

// ---------- reminders while dead reckoning ----------
const TIP1 = ['Keep phone oriented “exactly” to heading', ''];
const TIP2 = ['Check orientation, remember the 1:60 rule', '1° of error is about 1 nm off for every 60 nm flown'];
let tipTimer = null;
function hideTip() { clearTimeout(tipTimer); const t = $('tip'); if (t) t.style.display = 'none'; }
function showTip(m) {
  $('tipTxt').textContent = m[0]; $('tipSub').textContent = m[1]; $('tipSub').style.display = m[1] ? '' : 'none';
  $('tip').style.display = 'block';
  clearTimeout(tipTimer); tipTimer = setTimeout(hideTip, 30000);
}
function drTips(now) {
  const d = GD.dr, bar = $('freqBar');
  bar.classList.toggle('dim', !!(d && now - d.act >= 60000));      // the big frequency button fades and shrinks after the first minute of DR
  if (!d || !S.running) return;
  if (now >= d.nextTip) { showTip(d.tipN === 0 ? TIP1 : TIP2); d.tipN++; d.nextTip = now + 180000; }
}
$('tipX').addEventListener('click', hideTip);

// ---------- pilot-set speed ----------
const spdUnit = () => $('stSpdUnit').textContent.trim() === 'mph' ? 'mph' : 'kt';
const fromKt = k => spdUnit() === 'mph' ? k * MPH : k;
const toKtU = v => spdUnit() === 'mph' ? v / MPH : v;
function setUserSpd(kt) {
  GD.userTas = kt == null || !isFinite(kt) ? null : Math.min(250, Math.max(5, kt));
  log(GD.userTas == null ? 'Speed back to automatic' : 'Speed set by pilot: ' + ktMph(GD.userTas));
  if (S.drNotes) S.drNotes.push(GD.userTas == null ? 'Speed back to automatic' : 'Speed set by pilot: ' + ktMph(GD.userTas));
  renderGuide(Date.now()); navRender();
}
function spdStep(dir) {
  const base = userSpd() ? GD.userTas : (GD.shownGs != null ? GD.shownGs : 0);
  const v = Math.round(fromKt(base) / 5) * 5 + dir * 5;
  if (v < 5) return;                      // never below 5
  setUserSpd(toKtU(v));
}
$('stSpdUp').addEventListener('click', () => spdStep(1));
$('stSpdDn').addEventListener('click', () => spdStep(-1));
$('stSpdAuto').addEventListener('click', () => setUserSpd(null));
$('stSpdUnit').addEventListener('click', () => { $('stSpdUnit').textContent = spdUnit() === 'kt' ? 'mph' : 'kt'; try { localStorage.setItem('gpswatch.spdUnit', spdUnit()); } catch (e) {} renderGuide(Date.now()); });
try { const u = localStorage.getItem('gpswatch.spdUnit'); if (u === 'mph' || u === 'kt') $('stSpdUnit').textContent = u; } catch (e) {}

// ---------- guidance display ----------
// Compass rose (heading-up). cur = current heading, desired = heading to fly, trk = ground track (all in the display unit, or null).
function drawRose(cur, desired, trk) {
  const cv = $('rose'), dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d'), thumb = Math.min(w, h) < 150;
  g.setTransform(dpr, 0, 0, dpr, 0, 0); g.setLineDash([]); g.clearRect(0, 0, w, h);
  g.fillStyle = '#0e1626'; g.fillRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2 - (thumb ? 12 : 30), base = cur == null ? 0 : cur;
  const pt = (a, r) => [cx + Math.sin(rad(a - base)) * r, cy - Math.cos(rad(a - base)) * r];
  g.strokeStyle = '#2b3a58'; g.lineWidth = 2; g.beginPath(); g.arc(cx, cy, R, 0, 2 * Math.PI); g.stroke();
  const tk = R * (thumb ? .12 : .08);
  for (let a = 0; a < 360; a += thumb ? 30 : 10) {
    const big = a % 30 === 0, p1 = pt(a, R), p2 = pt(a, R - (big ? tk * 1.6 : tk));
    g.strokeStyle = big ? '#6f82a8' : '#2b3a58'; g.lineWidth = 1; g.beginPath(); g.moveTo(p1[0], p1[1]); g.lineTo(p2[0], p2[1]); g.stroke();
  }
  g.font = `bold ${thumb ? 10 : 15}px system-ui,sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle';
  (thumb ? [['N', 0]] : [['N', 0], ['E', 90], ['S', 180], ['W', 270]]).forEach(([t, a]) => {
    const p = pt(a, R - (thumb ? tk * 2.6 : 24)); g.fillStyle = t === 'N' ? '#ff6b6b' : '#8fa0c0'; g.fillText(t, p[0], p[1]);
  });
  if (!thumb) {   // degree numbers every 30 degrees outside the ring
    g.font = '11px system-ui,sans-serif'; g.fillStyle = '#6f82a8';
    for (let a = 30; a < 360; a += 30) { if (a % 90 === 0) continue; const p = pt(a, R + 14); g.fillText(String(a / 10), p[0], p[1]); }
  }
  if (trk != null) {   // ground track marker (diamond)
    const p = pt(trk, R + (thumb ? 0 : 1)), d = thumb ? 5 : 8;
    g.fillStyle = '#4dd0ff'; g.beginPath(); g.moveTo(p[0], p[1] - d); g.lineTo(p[0] + d * .7, p[1]); g.lineTo(p[0], p[1] + d); g.lineTo(p[0] - d * .7, p[1]); g.closePath(); g.fill();
  }
  if (desired != null) {
    const p1 = pt(desired, R + 1), pA = pt(desired - 7, R + (thumb ? 8 : 15)), pB = pt(desired + 7, R + (thumb ? 8 : 15));
    g.fillStyle = '#7CFC9A'; g.beginPath(); g.moveTo(p1[0], p1[1]); g.lineTo(pA[0], pA[1]); g.lineTo(pB[0], pB[1]); g.closePath(); g.fill();
    const q = pt(desired, R - tk * 3); g.strokeStyle = 'rgba(124,252,154,.85)'; g.lineWidth = thumb ? 2 : 3; g.beginPath(); g.moveTo(cx, cy); g.lineTo(q[0], q[1]); g.stroke();
  }
  const ac = thumb ? .6 : 1.4;
  g.fillStyle = '#fff'; g.beginPath(); g.moveTo(cx, cy - 12 * ac); g.lineTo(cx + 8 * ac, cy + 10 * ac); g.lineTo(cx, cy + 5 * ac); g.lineTo(cx - 8 * ac, cy + 10 * ac); g.closePath(); g.fill();
  g.fillStyle = cur == null ? '#555' : '#fff';   // lubber mark at top
  g.beginPath(); g.moveTo(cx, cy - R - 2); g.lineTo(cx + 6, cy - R - (thumb ? 9 : 14)); g.lineTo(cx - 6, cy - R - (thumb ? 9 : 14)); g.closePath(); g.fill();
  if (thumb) return;
  g.font = 'bold 15px system-ui,sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top'; g.fillStyle = cur == null ? '#8fa0c0' : '#fff';
  g.fillText(cur == null ? 'NO HEADING' : 'HDG ' + p3(cur) + '°' + unitCh(), 8, 6);
  g.textAlign = 'right'; g.font = '11px system-ui,sans-serif'; g.fillStyle = '#6f82a8'; g.fillText('HEADING UP', w - 8, 8);
}

function renderGuide(now) {
  GD.lastRender = now;
  const t = GD.target, l = S.last, dr = GD.dr, ok = compassOk(now), m = measured(now);
  const measuredMode = speedMeasured();
  $('destBar').classList.toggle('none', !t);
  $('gTitle').textContent = t ? afFull(t) + (t.e !== '' && t.e != null ? ` · elev ${t.e} ft` : '') + frsLine(t) : 'No destination chosen: tap to choose';
  $('gMode').value = cfg.drMode || 'cruise';
  if (t) {
    const L = freqList(t), at = L.filter(x => x.t === 'ATIS'), rest = L.filter(x => x.t !== 'ATIS');
    $('radioDest').innerHTML = `<b>${esc(afFull(t))}</b>` + (at.length ? `<br>${esc(fq(at))} <i>(listen first)</i>` : '') + `<br>${rest.length ? esc(fq(rest)) : 'No frequency listed'}`;
  }
  else $('radioDest').textContent = 'No destination chosen.';
  const pos = dr ? { lat: dr.lat, lon: dr.lon } : (l ? { lat: l.lat, lon: l.lon } : null);
  const u = unitCh();

  let comp;
  if (GD.comp.h == null) comp = 'Compass: no data yet (tap Enable compass; iPhones ask permission)';
  else if (!GD.comp.flat) comp = 'Compass: keep the phone FLAT, top pointing forward';
  else if (now - GD.comp.at >= 2500) comp = 'Compass: no recent data';
  else comp = `Compass reading ${p3(GD.comp.h)}°M${GD.comp.acc != null && GD.comp.acc >= 0 ? ' (±' + Math.round(GD.comp.acc) + '°)' : ''}`;
  $('gComp').textContent = 'Enable compass';
  $('gComp').style.display = GD.comp.h != null ? 'none' : '';

  // ----- always-visible strip: speed, track, altitude -----
  const gpsGs = m ? m.gs : (l && l.spd != null ? l.spd * KT : null);
  const gpsTrk = l && l.hdg != null && !isNaN(l.hdg) && l.spd * KT > 5 ? l.hdg : (m ? m.trk : null);
  const drGs = dr ? (dr.v ? dr.v.gs : (GD.frozen && GD.frozen.gs)) : null;
  const trkNow = dr ? (dr.v ? dr.v.trk : null) : gpsTrk;
  $('tTrk').classList.toggle('x', !!dr);
  $('stTrkLbl').textContent = dr ? (ok ? 'Track · compass' : 'Track · last known') : 'Track · GPS';
  $('stTrk').innerHTML = trkNow != null ? `${p3(toMagIf(trkNow))}°<small>${u}</small>` : '–';
  const altFt = l && l.alt != null ? Math.round(l.alt * FT + (cfg.altOff || 0)) : null;
  $('stAlt').textContent = altFt != null ? String(altFt) : '–';
  const te = t && t.e !== '' && t.e != null ? parseFloat(t.e) : NaN;
  $('stAltNote').textContent = (altFt != null && isFinite(te) ? `${altFt - te >= 0 ? '+' : '−'}${Math.abs(Math.round(altFt - te))} ft vs ${afShort(t)} ` : '') + (cfg.altOff ? `(takeoff corr ${cfg.altOff > 0 ? '+' : ''}${Math.round(cfg.altOff)} ft) ` : '');

  // ----- destination figures -----
  let steerT = null, gs = null, bad = '', r = null, cur = null, curSrc = '', desired = null;
  if (t && pos) {
    r = distBrg(pos.lat, pos.lon, t.lat, t.lon);
    const w = NAV.wind, tas = tasNow();
    if (measuredMode) { steerT = r.brg; gs = dr ? drGs : gpsGs; }
    else { const st = steer(r.brg, tas, w); if (st) { steerT = st.hdg; gs = st.gs; } else bad = 'Wind is too strong to hold this course at cruise speed.'; }
    desired = steerT;
  }
  if (ok) { cur = w360(toTrue(GD.comp.h) + (measuredMode ? GD.cOffT : GD.cOffH)); curSrc = 'phone compass'; }
  else if (!dr && m) { cur = m.trk; curSrc = 'GPS track'; if (r) desired = r.brg; }

  $('stSteerLbl').textContent = 'Heading · ' + (useMag() ? 'magnetic' : 'true') + (measuredMode ? ' (track)' : '');
  $('gSteer').innerHTML = steerT == null ? '–' : `${p3(toMagIf(steerT))}°<small>${u}</small>`;
  let turn = '', col = '';
  if (!t) turn = '';
  else if (!pos) turn = 'Waiting for a position: press Start.';
  else if (bad) { turn = bad; col = '#ff9a5c'; }
  else if (r.nm < 0.4) { turn = 'ARRIVING: look for the field'; col = '#7CFC9A'; }
  else if (cur != null && desired != null) {
    const dlt = angDiff(desired - cur);
    if (Math.abs(dlt) <= 3) { turn = 'ON COURSE'; col = '#7CFC9A'; }
    else { turn = (dlt > 0 ? 'TURN RIGHT ' : 'TURN LEFT ') + Math.abs(Math.round(dlt)) + '°'; col = Math.abs(dlt) > 15 ? '#ff9a5c' : '#ffd166'; }
  } else if (dr) { turn = 'No compass: fly the heading above.'; col = '#ff9a5c'; }
  $('gTurn').textContent = turn; $('gTurn').style.color = col;
  $('gNow').textContent = (cur != null ? `Now ${p3(toMagIf(cur))}°${u} (${curSrc}). ` : '') + comp;

  if (r) {
    $('gDist').textContent = r.nm.toFixed(1);
    let cs = gs, behind = false;
    const trvl = dr && dr.v ? { gs: dr.v.gs, trk: dr.v.trk } : (m ? { gs: m.gs, trk: m.trk } : null);
    if (trvl && trvl.gs > 5 && trvl.trk != null) { cs = trvl.gs * Math.cos(rad(angDiff(r.brg - trvl.trk))); behind = cs < 0; }
    if (cs != null && Math.abs(cs) > 5) {
      const mins = r.nm / cs * 60;
      $('gTime').textContent = behind ? '−' + fmtMin(-mins).replace('<1', '1') : fmtMin(mins);
      $('gEta').textContent = behind ? 'Airfield is behind you' : 'ETA ' + hhmm(new Date(now + mins * 60000));
    } else { $('gTime').textContent = '–'; $('gEta').textContent = behind ? 'Airfield is abeam' : ''; }
    $('gSrc').textContent = dr ? `DR ${ageStr((now - dr.t0) / 1000)}` : 'GPS';
  } else { $('gDist').textContent = '–'; $('gTime').textContent = '–'; $('gEta').textContent = ''; $('gSrc').textContent = ''; }

  // speed tile: GPS speed normally; ASSUMED speed (adjustable) once dead reckoning
  const shown = dr ? (t && gs != null ? gs : drGs) : gpsGs;
  GD.shownGs = dr ? shown : null;
  $('tSpd').classList.toggle('asm', !!dr);
  $('stSpdLbl').textContent = dr ? 'Assumed speed' : 'GPS speed';
  $('stSpdLbl').className = 'tl' + (dr ? ' warn' : '');
  $('gGs').textContent = shown != null ? String(Math.round(fromKt(shown))) : '–';
  $('stSpdAlt').textContent = shown != null ? (spdUnit() === 'kt' ? Math.round(shown * MPH) + ' mph' : Math.round(shown) + ' kt') : '';
  $('stSpdAuto').style.display = dr && userSpd() ? '' : 'none';
  $('gGsNote').textContent = dr ? (userSpd() ? 'set by you' : measuredMode ? 'last measured' : 'cruise + wind') : '';

  const notes = [];
  if (dr) notes.push(drEstimate().note);
  if (cfg.hdgRef === 'M' && !hasVar()) notes.push('Magnetic headings chosen but variation is not set: showing TRUE.');
  if (!hasVar()) notes.push('Magnetic variation is not set: the compass is treated as true.');
  if (ok && GD.offN < 10 && !dr) notes.push('Learning how the phone compass compares with GPS: keep flying straight and level for a minute.');
  else if (ok && GD.offN >= 10) notes.push(`Compass offset learned from GPS: ${GD.cOffH >= 0 ? '+' : ''}${Math.round(measuredMode ? GD.cOffT : GD.cOffH)}°.`);
  if (!measuredMode && !NAV.wind) notes.push('No wind estimate yet: assuming calm.');
  if (S.sim && S.truth && pos) notes.push(`TEST: real GPS is ${distBrg(pos.lat, pos.lon, S.truth.lat, S.truth.lon).nm.toFixed(2)} nm from the position used here.`);
  notes.push('Unverified and uncertified information: cross-check with the aircraft compass and your charts. A phone compass in an aircraft can be disturbed by metal, engine and electrics.');
  $('gNote').innerHTML = notes.map(n => '<div>' + esc(n) + '</div>').join('');
  drawRose(cur == null ? null : toMagIf(cur), desired == null ? null : toMagIf(desired), trkNow == null ? null : toMagIf(trkNow));
}

// ---------- wiring ----------
function pickRow(e) {
  const b = e.target.closest('.dv[data-key]');
  if (!b) return;
  const f = FIELDS.find(x => (x.lat + ',' + x.lon) === b.dataset.key);
  if (!f) return;
  if (GD.target && GD.target.lat === f.lat && GD.target.lon === f.lon) { if (typeof closeChooser === 'function') closeChooser(); }
  else if (typeof pickFromMap === 'function') pickFromMap(f);
  else setTarget(f);
}
$('divList').addEventListener('click', pickRow);
$('allList').addEventListener('click', pickRow);
$('allHit').addEventListener('click', pickRow);
$('gCancel').addEventListener('click', cancelTarget);
// tap an airfield symbol or label on the map to go there
$('divMap').addEventListener('click', e => {
  const rc = $('divMap').getBoundingClientRect(), x = e.clientX - rc.left, y = e.clientY - rc.top;
  let best = null, bd = 1e9;
  for (const h of NAV.hits || []) {
    const inBox = x >= h.l - 6 && x <= h.r + 6 && y >= h.t - 6 && y <= h.b + 6;
    const d = Math.hypot(x - h.x, y - h.y);
    const sc = inBox ? 0 : d <= 18 ? d : 1e9;
    if (sc < bd) { bd = sc; best = h; }
  }
  if (best && bd < 1e9) { if (typeof pickFromMap === 'function') pickFromMap(best.f); else setTarget(best.f); }
});
$('gComp').addEventListener('click', startCompass);
$('gMode').addEventListener('change', e => { cfg.drMode = e.target.value; saveCfg(); renderGuide(Date.now()); });
$('btnStart').addEventListener('click', startCompass);
$('btnSim').addEventListener('click', () => {
  if (!S.simAllowed) { showMsg('Simulated failures are disallowed for this flight.'); return; }
  if (!S.running && !S.sim) { showMsg('Press Start first, then simulate a GPS loss.'); return; }
  if (!S.sim && !confirm('Start a TEST? Real GPS fixes will be ignored until you press END simulation.')) return;
  if (S.sim && GD.dr && S.truth) {   // ending a simulation: report how far the estimate had drifted
    const j = distBrg(GD.dr.lat, GD.dr.lon, S.truth.lat, S.truth.lon), mins = (Date.now() - GD.dr.t0) / 60000;
    const msg = `Simulation ended: dead-reckoned position was ${j.nm.toFixed(2)} nm from the real position after ${mins.toFixed(1)} min and ${GD.dr.dist.toFixed(1)} nm flown`;
    log(msg); S.drNotes.push(msg);
  }
  S.sim = !S.sim; S.truth = null;
  $('btnSim').textContent = S.sim ? 'END simulation' : 'Simulate GPS loss';
  $('btnSim').classList.toggle('stop', S.sim);
  showMsg(S.sim ? 'TEST MODE: real GPS fixes are being ignored.' : '');
  log(S.sim ? 'Simulated GPS loss started' : 'Simulated GPS loss ended');
});
attachCompass();
setInterval(guideTick, 1000);
renderGuide(Date.now());
