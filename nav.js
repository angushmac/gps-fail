'use strict';
// Wind estimation + diversion airfields. Loaded after app.js (shares S, cfg, $, mean, pad, fmtPos, destPoint, log).

const KT = 1.94384, FT = 3.28084, NMI = 1852;
const FIELDS_KEY = 'gpswatch.fields';
const FREQS_KEY = 'gpswatch.freqs';
let FREQS = {};
try { FREQS = JSON.parse(localStorage.getItem(FREQS_KEY) || '{}') || {}; } catch (e) { FREQS = {}; }
const saveFreqs = () => { try { localStorage.setItem(FREQS_KEY, JSON.stringify(FREQS)); return true; } catch (e) { return false; } };
// radio frequency for an airfield: its own entry, else from an imported frequencies file
const ff = f => (f && ((f.frs && f.frs.length && primaryFreq(f.frs)) || f.fr || FREQS[String(f.id || '').toUpperCase()] || FREQS[String(f.ix || '').toUpperCase()])) || '';
// what to call an airfield: its name, with the code only when it is a real four-letter code (EGHA) or one you typed yourself
const afCode = f => { const c = String((f && f.id) || '').trim(); return /^[A-Za-z]{4}$/.test(c) ? c.toUpperCase() : (f && f.m && c ? c : ''); };
const afName = f => f ? (f.n || f.id || 'Airfield') : '';
const afShort = f => afCode(f) || afName(f);
const afFull = f => (afCode(f) ? afCode(f) + ' · ' : '') + afName(f);
const afMap = f => { if (afCode(f)) return afCode(f); let o = ''; for (const w of String(afName(f)).split(/\s+/)) { if ((o + ' ' + w).trim().length > 15 && o) break; o = (o + ' ' + w).trim(); } return o.slice(0, 18); };
// Dataset bookkeeping (v5.7): which curated datasets are loaded, from which source, valid when
const DS_KEY = 'gpswatch.datasets', UNDO_KEY = 'gpswatch.undo';
let DATASETS = {};
try { DATASETS = JSON.parse(localStorage.getItem(DS_KEY) || '{}') || {}; } catch (e) { DATASETS = {}; }
const saveDatasets = () => { try { localStorage.setItem(DS_KEY, JSON.stringify(DATASETS)); return true; } catch (e) { return false; } };
// frequencies for an airfield in the order a pilot would try them: radar, approach, tower, AFIS, A/G, CTAF, UNICOM, info.
// ATIS is shown first as "listen first" but is never the frequency to call.
const FPRI = ['RAD', 'APP', 'TWR', 'AFIS', 'A/G', 'AG', 'CTAF', 'UNIC', 'INFO', 'FIS'];
const frank = t => t === 'ATIS' ? -1 : (FPRI.indexOf(t) < 0 ? 99 : FPRI.indexOf(t));
const sortFreqs = frs => frs.sort((x, y) => frank(x.t) - frank(y.t));
const primaryFreq = frs => { const a = frs.filter(x => x.t !== 'ATIS').sort((x, y) => frank(x.t) - frank(y.t)); return a.length ? a[0].f : (frs.length ? frs[0].f : ''); };
function freqList(f) {
  const frs = f && f.frs && f.frs.length ? f.frs : (ff(f) ? [{ t: '', f: ff(f) }] : []);
  return frs.map(x => ({ t: x.t, f: x.f, c: x.c, ver: !!(f && f.vd) })).sort((x, y) => frank(x.t) - frank(y.t));
}
// 8.33 kHz channel names: an old 25 kHz frequency (…00, …25, …50, …75) is named five kHz higher (123.450 -> 123.455).
// Shown that way with a "?" because it was converted, not read from the AIP. 121.500 never changes; verified entries are shown as given.
function showF(raw, c, ver) {
  raw = String(raw || '').trim(); if (!raw) return '';
  if (c) return raw + '?';
  const k = Math.round(parseFloat(raw) * 1000);
  if (ver || isNaN(k) || k === 121500 || k % 25 !== 0) return raw;
  return ((k + 5) / 1000).toFixed(3) + '?';
}
const ffs = f => { if (!f) return ''; const p = ff(f), it = f.frs && f.frs.find(x => x.f === p); return showF(p, it && it.c, !!f.vd); };
const fq = a => a.map(x => (x.t ? x.t + ' ' : '') + showF(x.f, x.c, x.ver)).join(' · ');
const frsLine = f => {
  if (!f) return '';
  const l = freqList(f).filter(x => x.t !== 'ATIS').slice(0, 3);
  return l.length ? ' · ' + fq(l) : '';
};
// how much to trust an entry: your own, dated (verified), or not verified
const trustTag = f => f.m ? 'yours' : f.vd ? 'verified ' + f.vd : (f.ds ? 'unverified' : '');
const okMhz = s => /^\d{3}\.\d{2,3}$/.test(s) && +s >= 108 && +s < 137;
const WIND_MAX_KT = 40;             // nobody flies a microlight in more than this: a larger estimate is treated as an error
const WIND_MIN_KT = 43.5;           // below about 50 mph ground speed: not flying, so no wind estimate
const MAP_STEPS = [2, 5, 10, 25, 50, 100, 150];
const ZMIN = 2, ZMAX = 150;
const zToR = v => ZMIN * Math.pow(ZMAX / ZMIN, v / 1000), rToZ = r => 1000 * Math.log(Math.max(ZMIN, Math.min(ZMAX, r)) / ZMIN) / Math.log(ZMAX / ZMIN);
// Chooser zoom: at the first (fitted) zoom the nearest airfields all show. As you zoom out the near ones fade to small dots and lose their
// labels, and the ones around the edge of the ring take over the labels (at most 10 labelled, and the list below follows them).
function zoomSet(ref, R) {
  const all = nearestFields(ref, R, 150), R0 = NAV.R0 || R, z = Math.max(0, Math.min(1, (R - R0) / R0));
  all.forEach(r => { r.a = 1 - z * (1 - Math.max(0.18, Math.min(1, (r.nm / R) / 0.55))); });
  const lab = all.filter(r => r.a >= 0.6).slice(0, 10);
  lab.forEach((r, i) => { r.n = i + 1; });
  return { all, lab };
}
const MPHK = 1.15078, mphOf = k => Math.round(k * MPHK);
const ktm = k => `${Math.round(k)}\u00a0kt (${mphOf(k)}\u00a0mph)`;
const WIND_BAND_M = 244;            // only use samples within ~800 ft of current altitude
const NAV = {
  vel: [], alt: [], vs: null, autoPhase: 'cruise', phase: 'cruise', override: null,
  wind: null, windN: 0, lastCalc: 0, showDiv: false, closed: false, wasOpen: false, slowSince: 0
};

let FIELDS = [];
try {
  FIELDS = JSON.parse(localStorage.getItem(FIELDS_KEY) || '[]');
  if (!Array.isArray(FIELDS)) FIELDS = [];
} catch (e) { FIELDS = []; }

const rad = d => d * Math.PI / 180;
const deg = r => r * 180 / Math.PI;
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const p3 = x => { let n = ((Math.round(x) % 360) + 360) % 360; if (n === 0) n = 360; return String(n).padStart(3, '0'); };
const ageStr = s => s < 90 ? Math.round(s) + ' s' : Math.round(s / 60) + ' min';

// ---------- geometry ----------
function distBrg(lat1, lon1, lat2, lon2) {
  const p1 = rad(lat1), p2 = rad(lat2), dl = rad(lon2 - lon1), dp = p2 - p1;
  const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  const d = 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(a)));
  const y = Math.sin(dl) * Math.cos(p2);
  const x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return { nm: d / NMI, brg: (deg(Math.atan2(y, x)) + 360) % 360 };
}

// Wind triangle. w = {e,n} = velocity of the air mass over the ground (kt, towards).
// Returns heading to steer and resulting ground speed for a desired true track.
function steer(trackDeg, tas, w0) {
  let w = w0;
  const b = rad(trackDeg), ue = Math.sin(b), un = Math.cos(b);
  if (w && Math.hypot(w.e, w.n) > WIND_MAX_KT) w = null;   // never steer on an implausible wind
  const we = w ? w.e : 0, wn = w ? w.n : 0;
  const uw = ue * we + un * wn;
  const disc = uw * uw - (we * we + wn * wn) + tas * tas;
  if (disc < 0) return null;
  const s = uw + Math.sqrt(disc);
  if (s <= 1) return null;
  return { hdg: (deg(Math.atan2(s * ue - we, s * un - wn)) + 360) % 360, gs: s };
}

// ---------- speeds ----------
function tasFor(phase, altFt) {
  // v5.7a: one cruise IAS for every phase; IAS -> TAS at about +2% per 1000 ft
  let v = cfg.cruiseTas;
  if (altFt != null) v *= 1 + 0.02 * Math.max(0, altFt) / 1000;
  return v;
}

// The speed the whole app is using right now, so the map, airfield list and guidance agree:
// the pilot's own setting, else measured ground speed (when that mode is active), else stored cruise.
function speedBasis(altFt) {
  if (typeof GD !== 'undefined') {
    if (GD.userTas != null) return { tas: GD.userTas, src: 'set' };
    if (speedMeasured()) { const g = measuredGsNow(Date.now()); if (g != null && g > 0.5) return { tas: g, src: 'measured' }; }
  }
  return { tas: tasFor('cruise', altFt), src: 'cruise' };
}

// ---------- per-fix hook ----------
function navReset() {
  NAV.vel = []; NAV.alt = []; NAV.vs = null; NAV.wind = null; NAV.windN = 0; NAV.lastCalc = 0;
  NAV.autoPhase = 'cruise'; NAV.phase = NAV.override || 'cruise'; NAV.windLock = false;
}

function navOnFix(p, now) {
  const c = p.coords;
  if (c.altitude != null) {
    NAV.alt.push({ t: now, a: c.altitude });
    while (NAV.alt.length && now - NAV.alt[0].t > 120000) NAV.alt.shift();
  }
  updatePhase(now, c.altitude);
  if (c.speed != null && c.heading != null && !isNaN(c.heading) && c.speed * KT >= WIND_MIN_KT) {
    const last = NAV.vel[NAV.vel.length - 1];
    if (!last || now - last.t >= 2000) {
      const gs = c.speed * KT, r = rad(c.heading);
      NAV.vel.push({ t: now, ge: gs * Math.sin(r), gn: gs * Math.cos(r), alt: c.altitude, ph: NAV.phase });
      while (NAV.vel.length && now - NAV.vel[0].t > 900000) NAV.vel.shift();
    }
  }
  // not flying (below ~50 mph for 20 s, with a healthy GPS): discard the wind and its samples
  if (S.level < 2 && c.speed != null && c.speed * KT < WIND_MIN_KT) {
    if (!NAV.slowSince) NAV.slowSince = now;
    if (now - NAV.slowSince >= 20000) { NAV.vel = []; NAV.wind = null; NAV.windN = 0; }
  } else NAV.slowSince = 0;
  if (now - NAV.lastCalc >= 3000) { NAV.lastCalc = now; calcWind(now); }
}

function updatePhase(now, alt) {
  NAV.vs = null;
  if (alt != null) {
    let old = null;
    for (const s of NAV.alt) { if (now - s.t >= 25000 && now - s.t <= 40000) { old = s; break; } }
    if (old) NAV.vs = (alt - old.a) * FT / ((now - old.t) / 1000) * 60;
  }
  let ph = 'cruise';
  if (NAV.vs != null) { if (NAV.vs > 300) ph = 'climb'; else if (NAV.vs < -300) ph = 'descent'; }
  NAV.autoPhase = ph;
  NAV.phase = NAV.override || ph;
}

// ---------- wind estimate ----------
// Ground velocity vectors g_i = TAS_i * (unit heading) + wind. Least-squares fit of wind w so that
// |g_i - w| = TAS_i, with a weak prior towards the previous estimate to stay stable on straight legs.
function calcWind(now) {
  if (NAV.windLock) return;   // pilot chose "assume calm"
  const cur = S.last, curAlt = cur && cur.alt != null ? cur.alt : null;
  const climbing = NAV.phase === 'climb' || NAV.phase === 'descent';
  // Level flight: cruise samples from the last 15 min at the fixed cruise TAS, recent ones weighted more.
  // Climb/descent: only samples from the same phase (last 5 min) and the airspeed is left free, so the
  // climb speed does not matter; confidence is capped at Medium. Level flight then refines it.
  const pts = NAV.vel.filter(v => (climbing ? (v.ph === NAV.phase && now - v.t <= 300000) : (v.ph === 'cruise' && now - v.t <= 900000)) &&
    (curAlt == null || v.alt == null || Math.abs(v.alt - curAlt) <= WIND_BAND_M));
  NAV.windN = pts.length;
  if (pts.length < 12) return;
  const use = pts.map(v => ({ ge: v.ge, gn: v.gn, V: tasFor('cruise', v.alt != null ? v.alt * FT : null), alt: v.alt, wt: Math.exp(-(now - v.t) / 240000) }));
  const w0 = NAV.wind ? [NAV.wind.e, NAV.wind.n] : [0, 0];
  const w = w0.slice(), lam = 0.5;
  let A = null, rms = 0;
  for (let it = 0; it < 12; it++) {
    let V = null;
    if (climbing) { let sm = 0, sw = 0; for (const p of use) { sm += p.wt * Math.hypot(p.ge - w[0], p.gn - w[1]); sw += p.wt; } V = sm / sw; }
    let a = 0, b = 0, d = 0, sx = 0, sy = 0, ss = 0, n = 0;
    for (const p of use) {
      const dx = p.ge - w[0], dy = p.gn - w[1], m = Math.hypot(dx, dy);
      if (m < 1) continue;
      const ux = dx / m, uy = dy / m, r = m - (V != null ? V : p.V), k = p.wt;
      a += k * ux * ux; b += k * ux * uy; d += k * uy * uy; sx += k * ux * r; sy += k * uy * r; ss += k * r * r; n += k;
    }
    if (!n) return;
    const rx = sx - lam * (w[0] - w0[0]), ry = sy - lam * (w[1] - w0[1]);
    const a2 = a + lam, d2 = d + lam, det = a2 * d2 - b * b;
    const dwx = (d2 * rx - b * ry) / det, dwy = (-b * rx + a2 * ry) / det;
    w[0] += dwx; w[1] += dwy; A = { a, b, d, n }; rms = Math.sqrt(ss / n);
    if (Math.hypot(dwx, dwy) < 0.01) break;
  }
  const tr = A.a + A.d, det = A.a * A.d - A.b * A.b;
  const lmin = tr / 2 - Math.sqrt(Math.max(0, tr * tr / 4 - det));
  const q = lmin / A.n;               // 0 = all one heading, 0.5 = well spread headings
  let conf = q >= 0.25 ? 'High' : q >= 0.08 ? 'Medium' : 'Low', note = '';
  if (climbing && conf === 'High') conf = 'Medium';
  const spd = Math.hypot(w[0], w[1]);
  if (rms > 10) { conf = 'Low'; note = 'Poor fit: check your cruise IAS.'; }
  else if (spd > 60) { conf = 'Low'; note = 'Implausibly strong: check your cruise IAS.'; }
  if (climbing && !note) note = 'Estimated during the ' + (NAV.phase === 'climb' ? 'climb' : 'descent') + ' (airspeed discounted); level flight will refine it.';
  if (spd > WIND_MAX_KT) { NAV.windRej = { spd, at: now }; return; }
  const alts = use.filter(u => u.alt != null).map(u => u.alt);
  const old = NAV.wind;
  let we = w[0], wn = w[1];
  if (old) {
    const al = (conf === 'High' ? 0.3 : conf === 'Medium' ? 0.15 : 0.06) * (climbing ? 0.7 : 1);
    we = old.e + al * (w[0] - old.e); wn = old.n + al * (w[1] - old.n);
  }
  NAV.wind = {
    e: we, n: wn, spd: Math.hypot(we, wn), from: (deg(Math.atan2(we, wn)) + 180 + 360) % 360,
    conf, q, cnt: pts.length, rms, alt: alts.length ? mean(alts) : null, at: now, note
  };
}

// ---------- reference position (last fix, or dead-reckoned if signal poor/lost) ----------
function refPosition(now) {
  const l = S.last;
  if (!l) return null;
  const d = typeof drCurrent === 'function' ? drCurrent(now) : null;   // dead-reckoned position (guide.js), if GPS is degraded
  if (d) return { lat: d.lat, lon: d.lon, est: true, dt: d.dt, unc: d.unc, trk: d.trk };
  const dt = (now - l.at) / 1000;
  let gsKt = null, trk = null;
  const recent = NAV.vel.filter(v => v.t <= l.at && l.at - v.t <= 10000);
  if (recent.length) {
    const ge = mean(recent.map(v => v.ge)), gn = mean(recent.map(v => v.gn));
    gsKt = Math.hypot(ge, gn); trk = (deg(Math.atan2(ge, gn)) + 360) % 360;
  } else if (l.spd != null && l.hdg != null && !isNaN(l.hdg) && l.spd > 2) {
    gsKt = l.spd * KT; trk = l.hdg;
  }
  if (S.running && (S.level >= 2 || dt >= cfg.warnGap) && gsKt && dt > 1) {
    const [lat, lon] = destPoint(l.lat, l.lon, trk, gsKt / KT * dt);
    return { lat, lon, est: true, dt, unc: Math.max(0.3, dt / 3600 * 8), trk };
  }
  return { lat: l.lat, lon: l.lon, est: false, dt, unc: 0 };
}

// ---------- diversions ----------
// A likely diversion candidate: yours, dated (verified), or has a radio frequency. Unlisted strips stay out of the map and
// the nearest list unless "Show all strips" is on (they are always in the A-Z list). If fewer than 3 candidates are in
// range, the rest are included so the list is never empty.
const isCand = f => !!(f.m || f.vd || ff(f) || (f.frs && f.frs.length));
function nearestFields(ref, radiusNm, count) {
  const all = [], cand = [];
  for (const f of FIELDS) {
    const r = distBrg(ref.lat, ref.lon, f.lat, f.lon);
    if (r.nm <= radiusNm) { const o = { f, nm: r.nm, brg: r.brg }; all.push(o); if (isCand(f)) cand.push(o); }
  }
  const out = cfg.showAll || cand.length < 3 ? all : cand;
  out.sort((a, b) => a.nm - b.nm);
  return out.slice(0, count);
}

function renderDiv(now) {
  if (!S.running) return;
  const list = $('divList'), hdr = $('divHdr');
  const setNote = html => { list.dataset.sig = ''; list.innerHTML = html; };
  const ref = refPosition(now);
  if (!ref) { hdr.textContent = ''; setNote('<div class="note">No position yet.</div>'); return; }
  if (!FIELDS.length) {
    hdr.textContent = '';
    setNote('<div class="note">No airfields loaded. Import data in Set-up (Airfields).</div>');
    drawDivMap(ref, [], now);
    return;
  }
  hdr.textContent = ref.est
    ? `From estimated position (dead reckoning, rough ±${ref.unc.toFixed(1)} nm after ${ageStr(ref.dt)})`
    : `From last fix${ref.dt > 5 ? ' (' + ageStr(ref.dt) + ' old)' : ''}`;
  let rows = nearestFields(ref, cfg.divRadius, document.body.classList.contains('chooser') ? 10 : Math.min(10, Math.max(1, Math.round(cfg.divCount) || 5)));
  let mapRows = rows;
  if (document.body.classList.contains('chooser')) {
    const Rz = NAV.chooseR != null ? NAV.chooseR : (parseFloat(cfg.mapRange) || NAV.lastR || 25), zs = zoomSet(ref, Rz);
    mapRows = zs.all; rows = zs.lab;
  }
  if (!rows.length && !mapRows.length) { setNote(`<div class="note">No airfields within ${cfg.divRadius} nm.</div>`); return; }
  const altFt = S.last && S.last.alt != null ? S.last.alt * FT : null;
  const sb = speedBasis(altFt), tas = sb.tas;
  const w = sb.src === 'measured' ? null : NAV.wind;   // measured ground speed already includes the wind
  const mv = cfg.magVar != null && !isNaN(cfg.magVar) ? cfg.magVar : null;
  const tg = typeof GD !== 'undefined' ? GD.target : null;
  // rebuild the rows only when the set of airfields changes, so the Go to buttons stay put and taps are not lost
  const keys = rows.map(r => r.f.lat + ',' + r.f.lon);
  const sig = keys.join('|');
  if (list.dataset.sig !== sig) {
    list.innerHTML = rows.map((r, i) => `<div class="dv" data-key="${keys[i]}">` +
      `<div class="dl"><div class="dh"><span class="dn"></span>. <b class="di"></b> <span class="dnm"></span></div>` +
      `<div class="dd"><span class="d1"></span> nm · <span class="d2"></span>°T · <b>heading <span class="d3"></span></b> · ~<span class="d4"></span> min<span class="d5"></span><b class="d6"></b></div></div>` +
      `<div class="gobtn">Go</div></div>`).join('') + '<div class="note" data-foot></div>';
    list.dataset.sig = sig;
  }
  const els = list.querySelectorAll('.dv');
  // only the text inside persistent elements is updated, so a tap on a row is never lost to a re-draw
  const put = (el, c, v) => { const x = el.querySelector(c); if (x.textContent !== v) x.textContent = v; };
  rows.forEach((r, i) => {
    const el = els[i], sel = !!(tg && tg.lat === r.f.lat && tg.lon === r.f.lon);
    const st = steer(r.brg, tas, w);
    const hdg = st ? st.hdg : r.brg, gs = st ? st.gs : tas;
    const mins = r.nm / gs * 60;
    const magTxt = mv != null ? ` / ${p3(hdg - mv)}°M` : '';
    el.classList.toggle('sel', sel);
    put(el, '.dn', String(i + 1)); put(el, '.di', afCode(r.f)); put(el, '.dnm', r.f.n || r.f.id || '');
    put(el, '.d1', r.nm.toFixed(1)); put(el, '.d2', p3(r.brg)); put(el, '.d3', `${p3(hdg)}°T${magTxt}`);
    put(el, '.d4', String(Math.max(1, Math.round(mins))));
    put(el, '.d5', (r.f.e != null && r.f.e !== '' ? ` · elev ${r.f.e} ft` : '') + (r.f.ppr ? ' · PPR' : '') + (trustTag(r.f) ? ' · ' + trustTag(r.f) : ''));
    put(el, '.d6', frsLine(r.f));
    put(el, '.gobtn', sel ? 'Going ✓' : 'Go');
  });
  list.querySelector('[data-foot]').textContent = w
      ? `Wind used: ${p3(w.from)}° / ${ktm(w.spd)} (${w.conf}${S.level >= 2 ? ', frozen, ' + ageStr((now - w.at) / 1000) + ' old' : ''}) · ${sb.src === 'set' ? 'set TAS' : 'TAS'} ${ktm(tas)}`
      : sb.src === 'measured' ? `Speed used: ${ktm(tas)} measured ground speed; wind not used`
      : `No wind estimate: calm assumed · ${sb.src === 'set' ? 'set TAS' : 'TAS'} ${ktm(tas)}`;
  drawDivMap(ref, mapRows, now);
}

function renderWind(now) {
  const w = NAV.wind, chip = $('wChip');
  $('windCard').classList.toggle('have', !!w);   // block turns blue once a wind has been calculated
  $('wPhase').textContent = `${NAV.phase} · cruise IAS ${ktm(cfg.cruiseTas)}` + (NAV.vs != null ? ` · climb/descent rate ${Math.round(NAV.vs / 10) * 10} ft/min` : '');
  if (!w) {
    $('wBig').textContent = '–';
    chip.textContent = ''; chip.className = 'chip';
    $('wUpd').textContent = '–'; $('wAlt').textContent = '–'; $('wTol').textContent = '–';
    const rj = NAV.windRej && now - NAV.windRej.at < 90000 ? NAV.windRej : null;
    $('wDet').textContent = rj ? `Estimate of ${Math.round(rj.spd)} kt rejected: over ${WIND_MAX_KT} kt is not credible for a microlight. Check your speeds.` : S.running
      ? (S.last && S.last.spd != null && S.last.spd * KT < WIND_MIN_KT && S.level < 2
          ? 'No wind below 50 mph ground speed'
          : 'Computing; allow 1+ min at 50+ kt')
      : 'Starts after you press Start and are flying.';
    return;
  }
  const age = (now - w.at) / 1000, frozen = S.running && S.level >= 2;
  $('wBig').textContent = `${p3(w.from)}° / ${ktm(w.spd)}`;
  chip.textContent = w.conf; chip.className = 'chip ' + w.conf;
  $('wUpd').textContent = ageStr(age) + ' ago' + (frozen ? ' (frozen)' : '');
  $('wAlt').textContent = w.alt != null ? `near ${Math.round(w.alt * FT / 100) * 100} ft` : '–';
  $('wTol').textContent = `±${cfg.cruiseTol} kt (${mphOf(cfg.cruiseTol)} mph)`;
  $('wDet').textContent = w.note ||
    (frozen ? 'GPS degraded: the last wind estimate is being kept.' :
      (w.conf === 'Low' ? 'Low confidence: fly a turn, or a leg on a different heading, to improve it.' : ''));
}

function navRender() {
  const now = Date.now();
  renderWind(now);
  renderDiv(now);
}

// ---------- airfield data ----------
function saveFields() {
  try { localStorage.setItem(FIELDS_KEY, JSON.stringify(FIELDS)); return true; }
  catch (e) { return false; }
}

function snapshotForUndo(label) {
  try { localStorage.setItem(UNDO_KEY, JSON.stringify({ at: Date.now(), label, fields: FIELDS, freqs: FREQS, datasets: DATASETS })); }
  catch (e) { try { localStorage.removeItem(UNDO_KEY); } catch (e2) {} }
}
function undoImport() {
  try {
    const u = JSON.parse(localStorage.getItem(UNDO_KEY) || 'null');
    if (!u) return;
    FIELDS = u.fields || []; FREQS = u.freqs || {}; DATASETS = u.datasets || {};
    saveFields(); saveFreqs(); saveDatasets(); localStorage.removeItem(UNDO_KEY);
    fieldInfo('Last import undone.');
  } catch (e) { fieldInfo('Nothing to undo.'); }
}
// age and validity of a loaded dataset
function dsStatus(d) {
  const now = Date.now(), DAY = 86400000;
  const to = Date.parse(d.to), from = Date.parse(d.from);
  if (!isNaN(to) && now > to + DAY) return { warn: true, txt: 'EXPIRED: get an updated file' };
  if (!isNaN(from) && now - from > 28 * DAY) return { warn: true, txt: `built more than 28 days ago: check for an update` };
  return { warn: false, txt: !isNaN(from) || !isNaN(to) ? 'in date' : 'no validity dates in file' };
}
function renderDatasets() {
  const el = $('dsList'); if (!el) return;
  const names = Object.keys(DATASETS);
  el.innerHTML = names.map(n => {
    const d = DATASETS[n], st = dsStatus(d);
    return `<div class="dsl${st.warn ? ' warn' : ''}"><b>${esc(n)}</b> · ${d.count} airfields${d.airac ? ' · build cycle ' + esc(d.airac) : ''}${d.from ? ' · from ' + esc(d.from) : ''}${d.to ? ' to ' + esc(d.to) : ''} · ${esc(st.txt)}${d.source ? '<br>source: ' + esc(d.source) : ''}</div>`;
  }).join('');
  let has = false; try { has = !!localStorage.getItem(UNDO_KEY); } catch (e) {}
  $('fUndo').style.display = has ? '' : 'none';
}

function fieldInfo(msg) {
  $('fCount').textContent = `${FIELDS.length} airfield${FIELDS.length === 1 ? '' : 's'} stored on this device`;
  if (msg != null) $('fMsg').textContent = msg;
  renderDatasets();
  renderFieldList();
}

function parseCSV(t) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (q) {
      if (c === '"') { if (t[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; }
    else if (c !== '\r') f += c;
  }
  if (f.length || row.length) { row.push(f); rows.push(row); }
  return rows;
}

// gps-fail-airfields/1: {"schema","dataset","source","airac_cycle","valid_from","valid_to","fields":[{id,name,lat,lon,elev_ft,category,runways,freq:[{type,mhz}],ppr,notes}]}
function parseDatasetJSON(o) {
  if (!o || !Array.isArray(o.fields)) throw new Error('No "fields" list found in this dataset file');
  if (o.template === true || /template/i.test(String(o.dataset || ''))) throw new Error('This file is a template: fill it in, remove "template": true and rename the dataset');
  const meta = { name: String(o.dataset || 'dataset').trim().slice(0, 40) || 'dataset', source: String(o.source || ''), airac: String(o.airac_cycle || ''), from: String(o.valid_from || ''), to: String(o.valid_to || '') };
  const out = []; let total = 0, bad = 0;
  for (const f of o.fields) {
    total++;
    const lat = parseFloat(f.lat), lon = parseFloat(f.lon);
    if (isNaN(lat) || isNaN(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) { bad++; continue; }
    const frs = [];
    for (const q of (Array.isArray(f.freq) ? f.freq : [])) {
      const m = String(q.mhz == null ? '' : q.mhz).trim();
      if (okMhz(m)) frs.push({ t: String(q.type || '').toUpperCase().slice(0, 6), f: m }); else bad++;
    }
    out.push({ n: f.name || f.id || 'Airfield', id: String(f.id || '').toUpperCase(), lat, lon,
      e: f.elev_ft != null ? f.elev_ft : '', fr: primaryFreq(frs), frs: sortFreqs(frs), cat: String(f.category || '').toLowerCase(), ppr: !!f.ppr,
      rw: Array.isArray(f.runways) ? f.runways : [], nt: String(f.notes || ''), ds: meta.name, vd: String(f.verified || ''), sr: String(f.source || '') });
  }
  return { out, total, meta, bad };
}

function parseFieldText(text, countries) {
  const out = []; let total = 0;
  const t = text.trim();
  if (t[0] === '<') throw new Error('this looks like a web page, not a data file. Use "Update airfield data" above, or save the raw .json file to Files and choose that');
  if (t[0] === '{') {
    const o = JSON.parse(t);
    if (o && /index/i.test(String(o.schema || ''))) throw new Error('this is the list of data files (index.json), not airfields. Use "Update airfield data" above, or choose an airfields-XX.json file');
    return parseDatasetJSON(o);
  }
  if (t[0] === '[') {
    const arr = JSON.parse(t);
    for (const o of arr) {
      total++;
      const lat = parseFloat(o.lat != null ? o.lat : o.latitude), lon = parseFloat(o.lon != null ? o.lon : (o.lng != null ? o.lng : o.longitude));
      if (isNaN(lat) || isNaN(lon)) continue;
      out.push({ n: o.name || o.id || 'Airfield', id: o.id || o.icao || '', lat, lon, e: o.elev != null ? o.elev : (o.elev_ft != null ? o.elev_ft : ''), fr: String(o.freq || o.frequency || '') });
    }
    return { out, total };
  }
  const rows = parseCSV(text);
  if (rows.length < 2) return { out, total: 0 };
  const h = rows[0].map(x => x.trim().toLowerCase());
  const find = names => { for (const n of names) { const i = h.indexOf(n); if (i >= 0) return i; } return -1; };
  const iLat = find(['latitude_deg', 'lat', 'latitude']), iLon = find(['longitude_deg', 'lon', 'lng', 'longitude']);
  if (iLat < 0 || iLon < 0) throw new Error('Could not find latitude/longitude columns');
  const iName = find(['name']), iElev = find(['elevation_ft', 'elev_ft', 'elev', 'elevation']);
  const iType = find(['type']), iCty = find(['iso_country', 'country']), iFreq = find(['frequency', 'freq', 'frequency_mhz']), iIdent = find(['ident']);
  // optional curated columns: twr, app, radar, afis, ag, ctaf, info, category, ppr, notes, dataset, airac, valid_from, valid_to
  const fcols = [['TWR', ['twr']], ['APP', ['app', 'approach']], ['RAD', ['radar']], ['AFIS', ['afis']], ['A/G', ['ag', 'a/g']], ['CTAF', ['ctaf']], ['INFO', ['info']]]
    .map(([ty, ns]) => [ty, find(ns)]).filter(x => x[1] >= 0);
  const iCat = find(['category']), iPpr = find(['ppr']), iNote = find(['notes', 'note']), iDs = find(['dataset']);
  let meta = null, bad = 0;
  const idCols = ['icao_code', 'gps_code', 'local_code', 'icao', 'id', 'code', 'ident'].map(n => h.indexOf(n)).filter(i => i >= 0);
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    if (row.length < 3) continue;
    total++;
    const lat = parseFloat(row[iLat]), lon = parseFloat(row[iLon]);
    if (isNaN(lat) || isNaN(lon)) continue;
    if (iType >= 0) { const ty = (row[iType] || '').toLowerCase(); if (ty === 'heliport' || ty === 'closed' || ty === 'balloonport' || ty === 'seaplane_base') continue; }
    if (countries.length && iCty >= 0 && !countries.includes((row[iCty] || '').toUpperCase())) continue;
    let id = ''; for (const i of idCols) { if (row[i] && row[i].trim()) { id = row[i].trim(); break; } }
    if (iDs >= 0 && (row[iDs] || '').trim()) {
      if (!meta) { const g = n => { const i = find([n]); return i >= 0 ? (row[i] || '').trim() : ''; }; meta = { name: row[iDs].trim().slice(0, 40), source: '', airac: g('airac') || g('airac_cycle'), from: g('valid_from'), to: g('valid_to') }; }
    }
    const frs = [];
    for (const [ty, i] of fcols) { const m = (row[i] || '').trim(); if (m) { if (okMhz(m)) frs.push({ t: ty, f: m }); else bad++; } }
    const fld = { n: iName >= 0 ? row[iName] : (id || 'Airfield'), id, lat, lon, e: iElev >= 0 ? row[iElev] : '', fr: iFreq >= 0 ? (row[iFreq] || '').trim() : '', ix: iIdent >= 0 ? (row[iIdent] || '').trim() : '' };
    if (frs.length) { fld.frs = sortFreqs(frs); fld.fr = primaryFreq(frs); }
    if (iCat >= 0) fld.cat = (row[iCat] || '').trim().toLowerCase();
    if (iPpr >= 0) fld.ppr = /^(1|y|yes|true)$/i.test((row[iPpr] || '').trim());
    if (iNote >= 0) fld.nt = (row[iNote] || '').trim();
    if (meta) fld.ds = meta.name;
    out.push(fld);
  }
  return { out, total, meta, bad };
}

function importFreqs(text) {
  const rows = parseCSV(text), h = rows[0].map(x => x.trim().toLowerCase());
  const iI = h.indexOf('airport_ident'), iT = h.indexOf('type'), iF = h.indexOf('frequency_mhz');
  const pri = ['TWR', 'CTAF', 'A/G', 'AFIS', 'UNIC', 'APP', 'INFO', 'FIS'], best = {};
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r], id = (row[iI] || '').trim().toUpperCase(), fr = (row[iF] || '').trim();
    const p = pri.indexOf((row[iT] || '').trim().toUpperCase());
    if (!id || !fr || p < 0) continue;
    if (!best[id] || p < best[id].p) best[id] = { p, fr };
  }
  FREQS = {};
  Object.keys(best).forEach(k => { FREQS[k] = best[k].fr; });
  saveFreqs();
  const hit = FIELDS.filter(f => ff(f)).length;
  fieldInfo(`Frequencies loaded for ${Object.keys(FREQS).length} airfields; ${hit} of your ${FIELDS.length} stored airfields now have one.`);
}

async function importFile(file) {
  fieldInfo('Reading ' + file.name + '…');
  try {
    const text = await file.text();
    const head = text.slice(0, 400).toLowerCase();
    if (head.includes('airport_ident') && head.includes('frequency_mhz')) { importFreqs(text); return; }
    const countries = $('fCountry').value.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    const { out, total, meta, bad } = parseFieldText(text, countries);
    if (!out.length) { fieldInfo(`No usable airfields found in ${total} rows. Check the country filter and file format.`); return; }
    snapshotForUndo(file.name);
    // precedence: airfields you added or edited (m) beat curated datasets (ds), which beat plain imports
    const idOf = f => String(f.id || '').toUpperCase();
    const mine = new Set(FIELDS.filter(f => f.m && f.id).map(idOf));
    const curated = new Set(FIELDS.filter(f => f.ds && f.id).map(idOf));
    let incoming = out.filter(f => !f.id || !mine.has(idOf(f)));
    let skipped = out.length - incoming.length;
    if (meta) {
      const ids = new Set(incoming.map(idOf).filter(Boolean));
      FIELDS = FIELDS.filter(f => f.m || (f.ds !== meta.name && !(f.id && ids.has(idOf(f))))).concat(incoming);
      DATASETS[meta.name] = { source: meta.source, airac: meta.airac, from: meta.from, to: meta.to, count: incoming.length, imported: Date.now() };
      saveDatasets();
    } else {
      incoming = incoming.filter(f => !f.id || !curated.has(idOf(f)));
      skipped = out.length - incoming.length;
      FIELDS = FIELDS.filter(f => f.m || f.ds).concat(incoming);
    }
    const ok = saveFields();
    const what = meta ? `dataset "${meta.name}": ` : '';
    fieldInfo((ok ? `Imported ${what}${incoming.length} airfields (from ${total} rows).` :
      `Imported ${what}${incoming.length} airfields but this browser would not store them. Try a narrower country filter.`) +
      (skipped ? ` ${skipped} left out because you (or a curated dataset) already have them.` : '') +
      (bad ? ` ${bad} invalid value${bad === 1 ? '' : 's'} (coordinates or frequencies) ignored.` : '') + ' "Undo last import" is available below.');
  } catch (e) {
    fieldInfo('Import failed: ' + e.message);
  }
}

// ---------- coordinates ----------
// Accepts 52.1234, -1.2345, 1.2345 W, W 001 14.2, 52 07.4 N, 52-07-24 etc. Returns NaN if not understood.
function parseCoord(str, isLat) {
  if (str == null) return NaN;
  let s = String(str).trim().toUpperCase().replace(/[−–—]/g, '-').replace(/,/g, '.');
  if (!s) return NaN;
  let neg = false;
  const hm = s.match(/[NSEW]/g);
  if (hm) {
    if (hm.length > 1) return NaN;
    const h = hm[0];
    if (isLat ? (h === 'E' || h === 'W') : (h === 'N' || h === 'S')) return NaN;
    neg = h === 'S' || h === 'W';
    s = s.replace(/[NSEW]/g, ' ');
  }
  if (/^\s*-/.test(s)) neg = true;
  if (s.replace(/[\d.\s°'"′″-]/g, '')) return NaN;
  const nums = s.replace(/[°'"′″]/g, ' ').match(/\d+(?:\.\d+)?|\.\d+/g) || [];
  if (!nums.length || nums.length > 3) return NaN;
  if (nums.length > 1 && nums.slice(1).some(x => parseFloat(x) >= 60)) return NaN;
  let v = 0;
  nums.forEach((x, i) => { v += parseFloat(x) / Math.pow(60, i); });
  if (neg) v = -v;
  return Math.abs(v) <= (isLat ? 90 : 180) ? v : NaN;
}

let FEDIT = null;
function clearForm() {
  ['fName', 'fId', 'fLat', 'fLon', 'fElev', 'fFreq'].forEach(i => { $(i).value = ''; });
  FEDIT = null;
  $('fAdd').textContent = 'Add airfield';
  $('fCancel').style.display = 'none';
  $('fFormTitle').textContent = 'Add an airfield';
}

// checks the add-an-airfield boxes (set-up form or the in-flight form): returns { err } or { f }
function buildField(n, id, latS, lonS, et, frS) {
  n = String(n || '').trim(); id = String(id || '').trim(); et = String(et || '').trim();
  const lat = parseCoord(latS, true), lon = parseCoord(lonS, false);
  let e = '';
  if (!n) return { err: 'Please enter a name.' };
  if (isNaN(lat)) return { err: 'Latitude not understood. Use e.g. 52.1234 (negative for south) or 52 07.4 N.' };
  if (isNaN(lon)) return { err: 'Longitude not understood. Use e.g. -1.2345 (negative for west) or 1.2345 W.' };
  if (et !== '') {
    const ev = parseFloat(et.replace(/[−–]/g, '-').replace(',', '.'));
    if (isNaN(ev) || ev < -1500 || ev > 30000) return { err: 'Elevation should be a number of feet (or leave it blank).' };
    e = Math.round(ev);
  }
  const fr = String(frS || '').trim().replace(',', '.').replace(/\s*MHz$/i, '');
  if (fr !== '' && !/^\d{2,3}(\.\d{1,3})?$/.test(fr)) return { err: 'Frequency should look like 122.455 (or leave it blank).' };
  if (fr !== '' && (parseFloat(fr) < 118 || parseFloat(fr) > 137)) return { err: 'Aircraft radio frequencies are 118.000 to 137.000 MHz: check the number (or leave it blank).' };
  return { f: { n, id, lat, lon, e, fr, m: 1 } };
}
function addField() {
  const r = buildField($('fName').value, $('fId').value, $('fLat').value, $('fLon').value, $('fElev').value, $('fFreq').value);
  if (r.err) { fieldInfo(r.err); return; }
  const editing = !!FEDIT;
  if (FEDIT) Object.assign(FEDIT, r.f); else FIELDS.push(r.f);
  const ok = saveFields();
  clearForm();
  fieldInfo((editing ? 'Saved changes to ' : 'Added ') + r.f.n + (ok ? '.' : ', but this browser would not store it.'));
}

function fieldsMatching() {
  const q = $('fSearch').value.trim().toLowerCase();
  const rows = q ? FIELDS.filter(f => (f.n || '').toLowerCase().includes(q) || (f.id || '').toLowerCase().includes(q))
    : FIELDS.filter(f => f.m);
  return { rows: rows.slice(0, 25), total: rows.length, q };
}

function renderFieldList() {
  const { rows, total, q } = fieldsMatching();
  const el = $('fResults');
  if (!rows.length) {
    el.innerHTML = `<div class="note">${q ? 'No matches.' : 'Type in the search box to find an airfield to edit or delete. Airfields you add by hand are listed here.'}</div>`;
    return;
  }
  el.innerHTML = rows.map(f => {
    const i = FIELDS.indexOf(f);
    return `<div class="tk"><div class="tn">${esc(f.id ? f.id + ' · ' : '')}${esc(f.n)}${f.m ? ' <span class="note">(added or edited by you)</span>' : ''}</div>` +
      `<div class="td">${f.lat.toFixed(4)}, ${f.lon.toFixed(4)}${f.e !== '' && f.e != null ? ' · elev ' + esc(f.e) + ' ft' : ''}${ff(f) ? ' · ' + esc(ffs(f)) + ' MHz' : ''}</div>` +
      `<div class="tb"><button class="sec mini" data-act="edit" data-i="${i}">Edit</button>` +
      `<button class="sec mini stop" data-act="del" data-i="${i}">Delete</button></div></div>`;
  }).join('') + (total > rows.length ? `<div class="note">Showing ${rows.length} of ${total}. Type more of the name to narrow it down.</div>` : '');
}

// ---------- north-up map ----------
function niceRange(x) {
  for (const s of [5, 10, 15, 20, 25, 30, 40, 50, 60, 75, 100, 125, 150, 200]) if (s >= x) return s;
  return Math.ceil(x / 50) * 50;
}
const fmtNm = v => Number.isInteger(v) ? String(v) : v.toFixed(1);

function arrow(g, x1, y1, x2, y2, col, lw) {
  const a = Math.atan2(y2 - y1, x2 - x1), L = Math.hypot(x2 - x1, y2 - y1), hl = Math.min(8, L * 0.6);
  g.strokeStyle = col; g.fillStyle = col; g.lineWidth = lw;
  g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2 - Math.cos(a) * hl * 0.6, y2 - Math.sin(a) * hl * 0.6); g.stroke();
  g.beginPath(); g.moveTo(x2, y2);
  g.lineTo(x2 - hl * Math.cos(a - 0.4), y2 - hl * Math.sin(a - 0.4));
  g.lineTo(x2 - hl * Math.cos(a + 0.4), y2 - hl * Math.sin(a + 0.4));
  g.closePath(); g.fill();
}

// Wind inset. No wind calculated: one arrow, the track being made good. Wind calculated: the triangle
// (air vector = heading, wind, resultant ground track) with the resultant track in degrees true.
function drawWindInset(g, x, y, bw, bh) {
  const l = S.last, altFt0 = l && l.alt != null ? l.alt * FT : null, sb = speedBasis(altFt0);
  const w = sb.src === 'measured' ? null : NAV.wind;           // wind actually being used
  g.strokeStyle = NAV.wind ? 'rgba(77,208,255,.9)' : 'rgba(111,130,168,.55)'; g.lineWidth = 1; g.setLineDash([3, 3]);   // blue once wind is known; transparent so airfields behind stay visible
  g.strokeRect(x + .5, y + .5, bw - 1, bh - 1); g.setLineDash([]);
  const tas = sb.tas;
  const dv = typeof GD !== 'undefined' && GD.dr ? GD.dr.v : null;   // while dead reckoning: the heading and track being flown
  let hdg = null, trk = null, gs = null;
  if (dv && dv.trk != null) { trk = dv.trk; gs = dv.gs; hdg = dv.hdg != null ? dv.hdg : dv.trk; }
  else if (l && l.hdg != null && !isNaN(l.hdg) && l.spd * KT > 20) {
    trk = l.hdg;
    const st = w ? steer(trk, tas, w) : null;
    if (st) { hdg = st.hdg; gs = st.gs; } else { hdg = trk; gs = tas; }
  }
  g.font = '10px system-ui,sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
  g.fillStyle = '#6f82a8';
  g.fillText(sb.src === 'measured' ? 'MEASURED SPEED' : !w ? 'TRACK (no wind yet)' : sb.src === 'set' ? 'WIND vs SET SPEED' : 'WIND vs CRUISE', x + 5, y + 4);
  const area = { cx: x + bw / 2, cy: y + 14 + 38, hw: bw / 2 - 16, hh: 29 };
  const lab = (t, px, py, col, font) => {                       // small label, kept inside the box
    g.font = font || '9px system-ui,sans-serif'; g.fillStyle = col; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(t, Math.min(x + bw - 24, Math.max(x + 24, px)), Math.min(y + 84, Math.max(y + 18, py)));
  };
  if (hdg == null) {
    g.fillStyle = '#8fa0c0'; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText('no track yet', x + bw / 2, y + 40);
  } else if (!w) {
    // single arrow, no wind: ground track = heading
    const L = 28, o = [area.cx - Math.sin(rad(trk)) * L / 2, area.cy + Math.cos(rad(trk)) * L / 2], q = [area.cx + Math.sin(rad(trk)) * L / 2, area.cy - Math.cos(rad(trk)) * L / 2];
    arrow(g, o[0], o[1], q[0], q[1], '#7CFC9A', 2.5);
    lab(`${p3(trk)}°T`, q[0] + Math.sin(rad(trk)) * 17, q[1] - Math.cos(rad(trk)) * 12, '#7CFC9A', 'bold 11px system-ui,sans-serif');
  } else {
    const air = [Math.sin(rad(hdg)) * tas, -Math.cos(rad(hdg)) * tas];
    const gr = [air[0] + w.e, air[1] - w.n];
    const xs = [0, air[0], gr[0]], ys = [0, air[1], gr[1]];
    const minx = Math.min(...xs), maxx = Math.max(...xs), miny = Math.min(...ys), maxy = Math.max(...ys);
    const s = Math.min(area.hw * 2 / Math.max(1, maxx - minx), area.hh * 2 / Math.max(1, maxy - miny));
    const ox = area.cx - (minx + maxx) / 2 * s, oy = area.cy - (miny + maxy) / 2 * s;
    const P = v => [ox + v[0] * s, oy + v[1] * s];
    const o = P([0, 0]), a2 = P(air), q = P(gr);
    arrow(g, o[0], o[1], a2[0], a2[1], '#ffffff', 1.5);      // air vector (heading)
    arrow(g, a2[0], a2[1], q[0], q[1], '#8fd0ff', 2);        // wind
    arrow(g, o[0], o[1], q[0], q[1], '#7CFC9A', 2.5);        // resultant ground track
    const mid = (p, r, off) => { const dx = r[0] - p[0], dy = r[1] - p[1], n = Math.hypot(dx, dy) || 1; return [(p[0] + r[0]) / 2 - dy / n * off, (p[1] + r[1]) / 2 + dx / n * off]; };
    let m1 = mid(o, a2, 9); lab('HDG', m1[0], m1[1], '#ffffff');       // labels sit beside each arrow, never on the arrowheads
    m1 = mid(a2, q, 9); lab('WIND', m1[0], m1[1], '#8fd0ff');
    m1 = mid(o, q, -13); lab(`TRK ${p3(trk)}°T`, m1[0], m1[1], '#7CFC9A', 'bold 10px system-ui,sans-serif');
  }
  g.textAlign = 'left'; g.textBaseline = 'top'; g.font = '10px system-ui,sans-serif';
  const fitT = (t, tx, ty, px, bold) => { let sz = px; g.font = (bold ? 'bold ' : '') + sz + 'px system-ui,sans-serif'; while (sz > 7 && g.measureText(t).width > bw - 8) { sz--; g.font = (bold ? 'bold ' : '') + sz + 'px system-ui,sans-serif'; } g.fillText(t, tx, ty); };
  g.fillStyle = '#ffffff'; fitT(`${sb.src === 'measured' || !w ? 'SPEED' : 'AIR'} ${Math.round(tas)} kt/${mphOf(tas)} mph${sb.src === 'measured' || !w ? '' : ' TAS'}${hdg != null && w ? ' ' + p3(hdg) + '°' : ''}`, x + 5, y + bh - 36, 10);
  g.fillStyle = w ? '#8fd0ff' : NAV.wind ? '#8fa0c0' : '#ff4d4d'; fitT(w ? `WIND ${p3(w.from)}°/${Math.round(w.spd)} kt/${mphOf(w.spd)} mph` : NAV.wind ? 'WIND not used (measured)' : 'WIND not yet known', x + 5, y + bh - 24, 10);
  g.fillStyle = '#7CFC9A'; g.font = 'bold 11px system-ui,sans-serif';
  fitT(gs != null && trk != null ? `GROUND ${Math.round(gs)} kt/${mphOf(gs)} mph ${p3(trk)}°T` : 'GROUND –', x + 5, y + bh - 13, 11, true);
}

function drawDivMap(ref, rows, now) {
  const cv = $('divMap');
  const dpr = window.devicePixelRatio || 1, w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.setLineDash([]);
  const tgt = typeof GD !== 'undefined' ? GD.target : null;
  const isT = f => !!(tgt && f.lat === tgt.lat && f.lon === tgt.lon);
  if (tgt && !rows.some(r => isT(r.f))) {
    const rb = distBrg(ref.lat, ref.lon, tgt.lat, tgt.lon);
    rows = rows.concat([{ f: tgt, nm: rb.nm, brg: rb.brg }]);
  }
  const sel = NAV.chooseR != null ? NAV.chooseR : parseFloat(cfg.mapRange);   // chooser: zoom to fit the nearest candidates
  const far = rows.length ? Math.max(...rows.map(r => r.nm)) : 10;
  const R = !isNaN(sel) ? sel : niceRange(far * 1.12);
  NAV.lastR = R; $('mapRng').textContent = fmtNm(Math.round(R * 10) / 10) + ' nm';
  if (document.body.classList.contains('chooser')) {
    $('chZoomTx').textContent = (R >= 10 ? Math.round(R) : Math.round(R * 10) / 10) + ' nm';
    if (document.activeElement !== $('chZoom')) $('chZoom').value = Math.round(rToZ(R));
  }
  $('mapIn').disabled = R <= MAP_STEPS[0]; $('mapOut').disabled = R >= MAP_STEPS[MAP_STEPS.length - 1];
  const thumb = Math.min(w, h) < 150;
  const cx = w / 2, cy = h / 2, rr = Math.min(w, h) / 2 - (thumb ? 4 : 26), k = rr / R;
  g.fillStyle = '#0e1626'; g.fillRect(0, 0, w, h);

  // range rings
  g.lineWidth = 1; g.strokeStyle = '#2b3a58'; g.fillStyle = '#6f82a8';
  g.font = '11px system-ui,sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
  (thumb ? [R] : [R / 2, R]).forEach(rn => {
    g.setLineDash(rn === R ? [] : [4, 4]);
    g.beginPath(); g.arc(cx, cy, rn * k, 0, 2 * Math.PI); g.stroke();
    if (!thumb) g.fillText(fmtNm(rn) + ' nm', cx + rn * k * Math.SQRT1_2 + 3, cy - rn * k * Math.SQRT1_2 - 9);
  });
  g.setLineDash([]);
  g.strokeStyle = '#1c2840';
  g.beginPath(); g.moveTo(cx, cy - rr); g.lineTo(cx, cy + rr); g.moveTo(cx - rr, cy); g.lineTo(cx + rr, cy); g.stroke();
  g.textAlign = 'center';
  if (!thumb) {
    g.fillStyle = '#e8eefc'; g.font = 'bold 14px system-ui,sans-serif'; g.fillText('N', cx, cy - rr - 13);
    g.fillStyle = '#6f82a8'; g.font = '11px system-ui,sans-serif';
    g.fillText('S', cx, cy + rr + 13); g.fillText('E', cx + rr + 13, cy); g.fillText('W', cx - rr - 13, cy);
  }

  // recent track (last 20 min), clipped to the outer ring
  const ck = Math.cos(rad(ref.lat));
  const px = lon => cx + (lon - ref.lon) * 60 * ck * k, py = lat => cy - (lat - ref.lat) * 60 * k;
  const tr = S.track.filter(p => now - p[0] <= 1200000);
  if (tr.length > 1) {
    g.save();
    g.beginPath(); g.arc(cx, cy, rr + 6, 0, 2 * Math.PI); g.clip();
    const step = Math.max(1, Math.floor(tr.length / 200));
    g.strokeStyle = 'rgba(106,169,255,.75)'; g.lineWidth = 2; g.beginPath();
    for (let i = 0; i < tr.length; i += step) { const x = px(tr[i][2]), y = py(tr[i][1]); i ? g.lineTo(x, y) : g.moveTo(x, y); }
    const lp = tr[tr.length - 1];
    g.lineTo(px(lp[2]), py(lp[1]));
    g.stroke();
    g.restore();
  }
  // dead reckoning: dotted line from the last real fix to the estimated position (no change of track assumed)
  if (ref.est && S.last) {
    const lx = px(S.last.lon), ly = py(S.last.lat);
    g.setLineDash([1, 5]); g.lineCap = 'round'; g.strokeStyle = '#ff8a3d'; g.lineWidth = 3.5;
    g.beginPath(); g.moveTo(lx, ly);
    const tl = GD.dr && GD.dr.trail ? GD.dr.trail : [];
    for (const q of tl) g.lineTo(px(q[1]), py(q[0]));
    g.lineTo(cx, cy); g.stroke();
    g.setLineDash([]); g.lineCap = 'butt';
    g.strokeStyle = '#ff8a3d'; g.lineWidth = 2; g.beginPath(); g.arc(lx, ly, 4, 0, 2 * Math.PI); g.stroke();
    g.fillStyle = '#ff8a3d'; g.font = '11px system-ui,sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
    if (!thumb) g.fillText('last fix', lx + 8, ly);
  }

  // wind triangle inset: floats to the corner with the fewest airfields (never over the rose thumbnail or zoom controls)
  if (!thumb) {
    const bw = 150, bh = 124, M = 6;
    const corners = { TL: [M, M + 36], TR: [w - bw - M, M + 36], BL: [M, h - bh - 56], BR: [w - bw - M, h - bh - M] };
    const allowed = NAV.thumbBR ? ['TL', 'TR', 'BL'] : ['BR', 'TR', 'TL', 'BL'];
    const pts = rows.map(r => [cx + r.nm * Math.sin(rad(r.brg)) * k, cy - r.nm * Math.cos(rad(r.brg)) * k]);
    const sc = c => { const [x, y] = corners[c]; let n = 0;
      for (const q of pts) if (q[0] > x - 14 && q[0] < x + bw + 14 && q[1] > y - 14 && q[1] < y + bh + 14) n++;
      if (cx > x && cx < x + bw && cy > y && cy < y + bh) n += 3;
      for (const r of rows) { if (!(isT(r.f) || (!tgt && r === rows[0]))) continue;
        const ex = cx + (r.nm > R ? R : r.nm) * Math.sin(rad(r.brg)) * k, ey = cy - (r.nm > R ? R : r.nm) * Math.cos(rad(r.brg)) * k;
        for (let u = 0.04; u <= 1; u += 0.04) { const px2 = cx + (ex - cx) * u, py2 = cy + (ey - cy) * u; if (px2 > x - 4 && px2 < x + bw + 4 && py2 > y - 4 && py2 < y + bh + 4) { n += 6; break; } } }
      for (const hb of NAV.hits || []) if (hb.l < x + bw && hb.r > x && hb.t < y + bh && hb.b > y) n += 2;   // airfield labels from the last draw
      return n + (c === NAV.insetAt ? -0.5 : 0) + (c === 'BL' ? 0.4 : 0); };
    let best = allowed[0], bs = 1e9;
    for (const c of allowed) { const v = sc(c); if (v < bs) { bs = v; best = c; } }
    NAV.insetAt = best;
    const bxx = corners[best][0], byy = corners[best][1];
    NAV.insetBox = { l: bxx, t: byy, r: bxx + bw, b: byy + bh };
    g.fillStyle = 'rgba(10,16,30,.55)'; g.fillRect(bxx, byy, bw, bh);
    drawWindInset(g, bxx, byy, bw, bh);
  }

  // airfields
  const placed = []; let off = 0; NAV.hits = [];
  if (!thumb && NAV.insetBox) placed.push(NAV.insetBox);
  if (!thumb) {                                           // keep labels off the compass thumbnail, the zoom buttons and the aircraft's own text
    if (NAV.thumbBR) placed.push({ l: w - 126, t: h - 126, r: w, b: h });
    placed.push({ l: 0, t: h - 82, r: 172, b: h });
    placed.push(ref.est ? { l: cx - 8, t: cy - 10, r: cx + 96, b: cy + 38 } : { l: cx - 10, t: cy - 10, r: cx + 10, b: cy + 10 });
  }
  const dots = rows.map((r, i) => r.nm > R ? null : { i, x: cx + r.nm * Math.sin(rad(r.brg)) * k, y: cy - r.nm * Math.cos(rad(r.brg)) * k }).filter(Boolean);
  dots.push({ i: -1, x: cx, y: cy });   // the aircraft itself
  g.font = 'bold 12px system-ui,sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top';
  rows.forEach((r, i) => {
    if (r.nm > R) {
      off++;
      if (isT(r.f) && !thumb) {          // keep pointing at the chosen destination even when it is off the map
        const ex = cx + Math.sin(rad(r.brg)) * rr, ey = cy - Math.cos(rad(r.brg)) * rr;
        g.strokeStyle = 'rgba(124,252,154,.85)'; g.lineWidth = 2; g.setLineDash([5, 4]);
        g.beginPath(); g.moveTo(cx, cy); g.lineTo(ex, ey); g.stroke(); g.setLineDash([]);
        arrow(g, cx + Math.sin(rad(r.brg)) * (rr - 22), cy - Math.cos(rad(r.brg)) * (rr - 22), ex, ey, '#7CFC9A', 3);
        const lt = `${afMap(r.f)} ${r.nm.toFixed(0)} nm`;
        g.font = 'bold 12px system-ui,sans-serif'; g.textBaseline = 'middle';
        const lw = g.measureText(lt).width, lx = Math.min(w - lw - 4, Math.max(4, ex - lw / 2 - Math.sin(rad(r.brg)) * lw / 2)), ly = Math.min(h - 8, Math.max(8, ey - Math.cos(rad(r.brg)) * 16));
        g.fillStyle = 'rgba(10,16,30,.7)'; g.fillRect(lx - 2, ly - 8, lw + 4, 16); g.fillStyle = '#7CFC9A'; g.textAlign = 'left'; g.fillText(lt, lx, ly);
      }
      return;
    }
    const x = cx + r.nm * Math.sin(rad(r.brg)) * k, y = cy - r.nm * Math.cos(rad(r.brg)) * k;
    const isTg = isT(r.f);
    const col = isTg ? '#7CFC9A' : '#ffd166';
    if (isTg || (!tgt && i === 0)) {
      g.strokeStyle = isTg ? 'rgba(124,252,154,.85)' : 'rgba(255,209,102,.55)'; g.lineWidth = isTg ? 2 : 1.5; g.setLineDash([5, 4]);
      g.beginPath(); g.moveTo(cx, cy); g.lineTo(x, y); g.stroke(); g.setLineDash([]);
    }
    const fa = isTg || r.a == null ? 1 : r.a, faint = !isTg && fa < 0.6;
    g.globalAlpha = faint ? Math.max(0.3, fa) : 1;
    g.fillStyle = col; g.beginPath(); g.arc(x, y, isTg ? 7 : faint ? 3 : 5, 0, 2 * Math.PI); g.fill();
    g.globalAlpha = 1;
    if (faint && !thumb) { NAV.hits.push({ f: r.f, x, y, l: x, t: y, r: x, b: y }); if (NAV.pickF && r.f.lat === NAV.pickF.lat && r.f.lon === NAV.pickF.lon) { g.strokeStyle = '#fff'; g.lineWidth = 3; g.beginPath(); g.arc(x, y, 10, 0, 2 * Math.PI); g.stroke(); } return; }
    if (isTg) { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.arc(x, y, 11, 0, 2 * Math.PI); g.stroke(); }
    const t = thumb ? '' : `${isTg ? 'GO' : (r.n || i + 1)} ${afMap(r.f)} ${r.nm.toFixed(0)}nm`;
    const tw = g.measureText(t).width;
    const cands = [[x + 8, y - 7], [x - 8 - tw, y - 7], [x - tw / 2, y - 24], [x - tw / 2, y + 9],
      [x + 10, y + 8], [x - 10 - tw, y + 8], [x + 10, y - 22], [x - 10 - tw, y - 22],
      [x - tw / 2, y - 40], [x - tw / 2, y + 26], [x + 22, y - 34], [x - 22 - tw, y - 34], [x + 22, y + 22], [x - 22 - tw, y + 22]];
    const overlap = bx => { let a = 0; for (const p of placed) { const ow = Math.min(bx.r, p.r) - Math.max(bx.l, p.l), oh = Math.min(bx.b, p.b) - Math.max(bx.t, p.t); if (ow > 0 && oh > 0) a += ow * oh; }
      for (const d of dots) { if (d.i === i) continue; if (d.x > bx.l - 5 && d.x < bx.r + 5 && d.y > bx.t - 5 && d.y < bx.b + 5) a += 120; }
      if (bx.l < 2 || bx.r > w - 2 || bx.t < 2 || bx.b > h - 2) a += 400; return a; };
    let pick = cands[0], bestA = 1e9;
    for (const c of cands) { const bx = { l: c[0], t: c[1], r: c[0] + tw, b: c[1] + 14 }, a = overlap(bx) + (c === cands[0] ? 0 : 1); if (a < bestA) { bestA = a; pick = c; if (a <= 1) break; } }
    placed.push({ l: pick[0], t: pick[1], r: pick[0] + tw, b: pick[1] + 14 });
    if (!thumb) NAV.hits.push({ f: r.f, x, y, l: pick[0], t: pick[1], r: pick[0] + tw, b: pick[1] + 14 });
    if (!thumb) {
      const lx = Math.min(pick[0] + tw, Math.max(pick[0], x)), ly = Math.min(pick[1] + 14, Math.max(pick[1], y));
      if (Math.hypot(lx - x, ly - y) > 16) { g.strokeStyle = col; g.globalAlpha = .6; g.lineWidth = 1; g.setLineDash([]); g.beginPath(); g.moveTo(x, y); g.lineTo(lx, ly); g.stroke(); g.globalAlpha = 1; }
      g.fillStyle = 'rgba(10,16,30,.55)'; g.fillRect(pick[0] - 2, pick[1] - 1, tw + 4, 15);
      g.fillStyle = col; g.fillText(t, pick[0], pick[1]);
    }
    if (NAV.pickF && r.f.lat === NAV.pickF.lat && r.f.lon === NAV.pickF.lon) { g.strokeStyle = '#fff'; g.lineWidth = 3; g.setLineDash([]); g.beginPath(); g.arc(x, y, 12, 0, 2 * Math.PI); g.stroke(); }   // selected, waiting for confirmation
  });

  // aircraft
  const l = S.last;
  const hd = ref.est ? (ref.trk != null ? ref.trk : null) : (l && l.hdg != null && !isNaN(l.hdg) && l.spd > 2 ? l.hdg : null);   // dead reckoning: the track being flown, not the stale last-fix heading
  g.save(); g.translate(cx, cy); g.fillStyle = '#fff';
  g.beginPath();
  if (hd != null) { g.rotate(rad(hd)); g.moveTo(0, -10); g.lineTo(6, 7); g.lineTo(0, 3); g.lineTo(-6, 7); g.closePath(); }
  else g.arc(0, 0, 5, 0, 2 * Math.PI);
  g.fill(); g.restore();
  if (thumb) return;
  g.font = '11px system-ui,sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
  g.fillStyle = ref.est ? '#ff9a5c' : '#8fa0c0';
  g.fillText(ref.est ? 'est. position' : 'last fix', cx + 10, cy + 14);

  g.textAlign = 'left'; g.textBaseline = 'top'; g.fillStyle = '#6f82a8';
  g.fillText('NORTH UP', 8, 6);
  if (off) g.fillText(`+${off} beyond ${R} nm`, 8, 22);
}


// ---------- wiring ----------
$('selPhase').addEventListener('change', e => {
  NAV.override = e.target.value === 'auto' ? null : e.target.value;
  NAV.phase = NAV.override || NAV.autoPhase;
  navRender();
});
$('fUndo').addEventListener('click', undoImport);
$('fileIn').addEventListener('change', e => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; });
$('fAdd').addEventListener('click', addField);
$('fCancel').addEventListener('click', () => { clearForm(); fieldInfo('Edit cancelled.'); });
$('fSearch').addEventListener('input', renderFieldList);
$('fUse').addEventListener('click', () => {
  if (!S.last) { fieldInfo('No GPS position yet: start monitoring first.'); return; }
  $('fLat').value = S.last.lat.toFixed(5);
  $('fLon').value = S.last.lon.toFixed(5);
  if (S.last.alt != null) $('fElev').value = Math.round(S.last.alt * FT);
  fieldInfo('Filled in your current position. GPS altitude can be 50 ft or more out, so check the elevation.');
});
$('fResults').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  const i = +b.dataset.i, f = FIELDS[i];
  if (!f) return;
  if (b.dataset.act === 'del') {
    if (confirm(`Delete ${f.id ? f.id + ' ' : ''}${f.n}?`)) { FIELDS.splice(i, 1); saveFields(); fieldInfo('Deleted.'); }
  } else {
    FEDIT = f;
    $('fName').value = f.n; $('fId').value = f.id || '';
    $('fLat').value = f.lat; $('fLon').value = f.lon; $('fElev').value = f.e == null ? '' : f.e; $('fFreq').value = f.fr || '';
    $('fAdd').textContent = 'Save changes';
    $('fCancel').style.display = '';
    $('fFormTitle').textContent = 'Editing ' + f.n;
    $('fName').scrollIntoView({ block: 'center' });
  }
});
// shown once each time the map comes out by itself because the GPS has failed (real or simulated)
function showLossWarn() {}
$('lwOk').addEventListener('click', () => { $('lossWarn').style.display = 'none'; });

function zoomMap(dir) {
  if (document.body.classList.contains('chooser')) {
    const cur = NAV.chooseR != null ? NAV.chooseR : (NAV.lastR || 10);
    NAV.chooseR = dir > 0 ? (MAP_STEPS.find(s => s > cur + 0.01) || ZMAX) : ([...MAP_STEPS].reverse().find(s => s < cur - 0.01) || ZMIN);
    navRender(); return;
  }
  NAV.chooseR = null;                      // a manual zoom overrides the automatic fit
  let cur = parseFloat(cfg.mapRange);
  if (isNaN(cur)) cur = MAP_STEPS.reduce((b, s) => Math.abs(s - NAV.lastR) < Math.abs(b - NAV.lastR) ? s : b, 25);
  let i = MAP_STEPS.indexOf(cur); if (i < 0) i = 1;
  i = Math.max(0, Math.min(MAP_STEPS.length - 1, i + dir));
  cfg.mapRange = String(MAP_STEPS[i]); saveCfg(); navRender();
}
$('mapIn').addEventListener('click', () => zoomMap(-1));
$('mapOut').addEventListener('click', () => zoomMap(1));
$('fClear').addEventListener('click', () => {
  if (confirm('Delete all stored airfields?')) { snapshotForUndo('before delete all'); FIELDS = []; DATASETS = {}; saveFields(); saveDatasets(); fieldInfo('All airfields removed. "Undo last import" can bring them back.'); }
});
fieldInfo('');
navRender();

// ---------- aircraft speeds ----------
function loadSpeeds() { $('spCruise').value = Math.round(cfg.cruiseTas); $('spMph').textContent = '= ' + mphOf(cfg.cruiseTas) + ' mph'; }
function saveSpeeds() {
  const v = parseFloat($('spCruise').value);
  cfg.cruiseTas = v >= 20 && v <= 250 ? v : DEFAULTS.cruiseTas; cfg.cruiseTol = 5;
  saveCfg(); loadSpeeds();
  NAV.wind = null; NAV.lastCalc = 0; calcWind(Date.now());
  navRender();
}
$('spCruise').addEventListener('change', saveSpeeds);
$('spCruise').addEventListener('input', () => { const v = parseFloat($('spCruise').value); if (v > 0) $('spMph').textContent = '= ' + mphOf(v) + ' mph'; });
loadSpeeds();
