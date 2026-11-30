'use strict';
// Wind estimation + diversion airfields. Loaded after app.js (shares S, cfg, $, mean, pad, fmtPos, destPoint, log).

const KT = 1.94384, FT = 3.28084, NMI = 1852;
const FIELDS_KEY = 'gpswatch.fields';
const WIND_BAND_M = 244;            // only use samples within ~800 ft of current altitude
const NAV = {
  vel: [], alt: [], vs: null, autoPhase: 'cruise', phase: 'cruise', override: null,
  wind: null, windN: 0, lastCalc: 0, showDiv: false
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
function steer(trackDeg, tas, w) {
  const b = rad(trackDeg), ue = Math.sin(b), un = Math.cos(b);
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
  let v = phase === 'climb' ? cfg.climbTas : phase === 'descent' ? cfg.descTas : cfg.cruiseTas;
  if (cfg.speedsIas && altFt != null) v *= 1 + 0.02 * Math.max(0, altFt) / 1000; // rough IAS->TAS
  return v;
}

// ---------- per-fix hook ----------
function navReset() {
  NAV.vel = []; NAV.alt = []; NAV.vs = null; NAV.wind = null; NAV.windN = 0; NAV.lastCalc = 0;
  NAV.autoPhase = 'cruise'; NAV.phase = NAV.override || 'cruise';
}

function navOnFix(p, now) {
  const c = p.coords;
  if (c.altitude != null) {
    NAV.alt.push({ t: now, a: c.altitude });
    while (NAV.alt.length && now - NAV.alt[0].t > 120000) NAV.alt.shift();
  }
  updatePhase(now, c.altitude);
  if (c.speed != null && c.heading != null && !isNaN(c.heading) && c.speed * KT >= 25) {
    const last = NAV.vel[NAV.vel.length - 1];
    if (!last || now - last.t >= 2000) {
      const gs = c.speed * KT, r = rad(c.heading);
      NAV.vel.push({ t: now, ge: gs * Math.sin(r), gn: gs * Math.cos(r), alt: c.altitude, ph: NAV.phase });
      while (NAV.vel.length && now - NAV.vel[0].t > 900000) NAV.vel.shift();
    }
  }
  if (now - NAV.lastCalc >= 5000) { NAV.lastCalc = now; calcWind(now); }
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
  const cur = S.last, curAlt = cur && cur.alt != null ? cur.alt : null;
  const pts = NAV.vel.filter(v => now - v.t <= 600000 &&
    (curAlt == null || v.alt == null || Math.abs(v.alt - curAlt) <= WIND_BAND_M));
  NAV.windN = pts.length;
  if (pts.length < 10) return;
  const use = pts.map(v => ({ ge: v.ge, gn: v.gn, V: tasFor(v.ph, v.alt != null ? v.alt * FT : null), alt: v.alt }));
  const w0 = NAV.wind ? [NAV.wind.e, NAV.wind.n] : [0, 0];
  const w = w0.slice(), lam = 1;
  let A = null, rms = 0;
  for (let it = 0; it < 12; it++) {
    let a = 0, b = 0, d = 0, sx = 0, sy = 0, ss = 0, n = 0;
    for (const p of use) {
      const dx = p.ge - w[0], dy = p.gn - w[1], m = Math.hypot(dx, dy);
      if (m < 1) continue;
      const ux = dx / m, uy = dy / m, r = m - p.V;
      a += ux * ux; b += ux * uy; d += uy * uy; sx += ux * r; sy += uy * r; ss += r * r; n++;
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
  const spd = Math.hypot(w[0], w[1]);
  if (rms > 10) { conf = 'Low'; note = 'Poor fit: check your TAS settings.'; }
  else if (spd > 60) { conf = 'Low'; note = 'Implausibly strong: check your TAS settings.'; }
  const alts = use.filter(u => u.alt != null).map(u => u.alt);
  NAV.wind = {
    e: w[0], n: w[1], spd, from: (deg(Math.atan2(w[0], w[1])) + 180 + 360) % 360,
    conf, q, n: A.n, rms, alt: alts.length ? mean(alts) : null, at: now, note
  };
}

// ---------- reference position (last fix, or dead-reckoned if signal poor/lost) ----------
function refPosition(now) {
  const l = S.last;
  if (!l) return null;
  const dt = (now - l.at) / 1000;
  let gsKt = null, trk = null;
  const recent = NAV.vel.filter(v => v.t <= l.at && l.at - v.t <= 10000);
  if (recent.length) {
    const ge = mean(recent.map(v => v.ge)), gn = mean(recent.map(v => v.gn));
    gsKt = Math.hypot(ge, gn); trk = (deg(Math.atan2(ge, gn)) + 360) % 360;
  } else if (l.spd != null && l.hdg != null && !isNaN(l.hdg) && l.spd > 2) {
    gsKt = l.spd * KT; trk = l.hdg;
  }
  if (S.running && S.level >= 2 && gsKt && dt > 1) {
    const [lat, lon] = destPoint(l.lat, l.lon, trk, gsKt / KT * dt);
    return { lat, lon, est: true, dt, unc: Math.max(0.3, dt / 3600 * 8) };
  }
  return { lat: l.lat, lon: l.lon, est: false, dt, unc: 0 };
}

// ---------- diversions ----------
function nearestFields(ref, radiusNm, count) {
  const out = [];
  for (const f of FIELDS) {
    const r = distBrg(ref.lat, ref.lon, f.lat, f.lon);
    if (r.nm <= radiusNm) out.push({ f, nm: r.nm, brg: r.brg });
  }
  out.sort((a, b) => a.nm - b.nm);
  return out.slice(0, count);
}

function renderDiv(now) {
  const card = $('divCard'), auto = S.running && S.level >= 2;
  if (!(auto || NAV.showDiv)) { card.style.display = 'none'; return; }
  card.style.display = 'block';
  card.classList.toggle('alert', auto);
  const list = $('divList'), hdr = $('divHdr');
  const ref = refPosition(now);
  if (!ref) { hdr.textContent = ''; list.innerHTML = '<div class="note">No position yet.</div>'; return; }
  if (!FIELDS.length) {
    hdr.textContent = '';
    list.innerHTML = '<div class="note">No airfields loaded. Open "Airfields" below to import data.</div>';
    return;
  }
  hdr.textContent = ref.est
    ? `From estimated position (dead reckoning, rough ±${ref.unc.toFixed(1)} nm after ${ageStr(ref.dt)})`
    : `From last fix${ref.dt > 5 ? ' (' + ageStr(ref.dt) + ' old)' : ''}`;
  const rows = nearestFields(ref, cfg.divRadius, cfg.divCount);
  if (!rows.length) { list.innerHTML = `<div class="note">No airfields within ${cfg.divRadius} nm.</div>`; return; }
  const altFt = S.last && S.last.alt != null ? S.last.alt * FT : null;
  const tas = tasFor('cruise', altFt);
  const w = NAV.wind;
  const mv = cfg.magVar != null && !isNaN(cfg.magVar) ? cfg.magVar : null;
  list.innerHTML = rows.map(r => {
    const st = steer(r.brg, tas, w);
    const hdg = st ? st.hdg : r.brg, gs = st ? st.gs : tas;
    const mins = r.nm / gs * 60;
    const magTxt = mv != null ? ` / ${p3(hdg - mv)}°M` : '';
    return `<div class="dv"><div class="dh"><b>${esc(r.f.id || '')}</b> ${esc(r.f.n)}</div>` +
      `<div class="dd">${r.nm.toFixed(1)} nm · bearing ${p3(r.brg)}°T · <b>steer ${p3(hdg)}°T${magTxt}</b> · ~${Math.max(1, Math.round(mins))} min` +
      `${r.f.e != null && r.f.e !== '' ? ' · elev ' + esc(r.f.e) + ' ft' : ''}</div></div>`;
  }).join('') +
    `<div class="note">${w
      ? `Wind used: ${p3(w.from)}° / ${Math.round(w.spd)} kt (${w.conf}${S.level >= 2 ? ', frozen at ' + ageStr((now - w.at) / 1000) + ' old' : ''}, ±${cfg.cruiseTol} kt). `
      : 'No wind estimate yet: assuming calm, so headings are unadjusted. '}` +
    `Steer uses cruise TAS ${Math.round(tas)} kt. Check each field's status, runway and PPR before use.</div>`;
}

function renderWind(now) {
  const w = NAV.wind;
  const phaseTxt = `Phase: ${NAV.phase}${NAV.override ? ' (set)' : ' (auto)'}` +
    (NAV.vs != null ? ` · ${Math.round(NAV.vs / 10) * 10} fpm` : '');
  $('wPhase').textContent = phaseTxt;
  if (!w) {
    $('wBig').textContent = '–';
    $('wSub').textContent = S.running
      ? `Collecting data (${NAV.windN} samples). Needs a few tens of seconds above 25 kt ground speed.`
      : 'Starts after you press Start and are flying.';
    $('wDet').textContent = '';
    return;
  }
  const age = (now - w.at) / 1000;
  $('wBig').textContent = `${p3(w.from)}° / ${Math.round(w.spd)} kt`;
  $('wSub').textContent = `${w.conf} confidence · ±${cfg.cruiseTol} kt · updated ${ageStr(age)} ago` +
    (w.alt != null ? ` · near ${Math.round(w.alt * FT / 100) * 100} ft` : '') +
    (S.running && S.level >= 2 ? ' · frozen (GPS degraded)' : '');
  $('wDet').textContent = w.note ||
    (w.conf === 'Low' ? 'Low confidence: fly a turn, or a leg on a different heading, to improve the estimate.' : '');
}

function navRender() {
  const now = Date.now();
  renderWind(now);
  renderDiv(now);
  $('btnDiv').textContent = NAV.showDiv ? 'Hide airfields' : 'Nearest airfields';
}

// ---------- airfield data ----------
function saveFields() {
  try { localStorage.setItem(FIELDS_KEY, JSON.stringify(FIELDS)); return true; }
  catch (e) { return false; }
}

function fieldInfo(msg) {
  $('fCount').textContent = `${FIELDS.length} airfield${FIELDS.length === 1 ? '' : 's'} stored on this device`;
  if (msg != null) $('fMsg').textContent = msg;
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

function parseFieldText(text, countries) {
  const out = []; let total = 0;
  const t = text.trim();
  if (t[0] === '[') {
    const arr = JSON.parse(t);
    for (const o of arr) {
      total++;
      const lat = parseFloat(o.lat != null ? o.lat : o.latitude), lon = parseFloat(o.lon != null ? o.lon : (o.lng != null ? o.lng : o.longitude));
      if (isNaN(lat) || isNaN(lon)) continue;
      out.push({ n: o.name || o.id || 'Airfield', id: o.id || o.icao || '', lat, lon, e: o.elev != null ? o.elev : (o.elev_ft != null ? o.elev_ft : '') });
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
  const iType = find(['type']), iCty = find(['iso_country', 'country']);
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
    out.push({ n: iName >= 0 ? row[iName] : (id || 'Airfield'), id, lat, lon, e: iElev >= 0 ? row[iElev] : '' });
  }
  return { out, total };
}

async function importFile(file) {
  fieldInfo('Reading ' + file.name + '…');
  try {
    const text = await file.text();
    const countries = $('fCountry').value.split(',').map(s => s.trim().toUpperCase()).filter(Boolean);
    const { out, total } = parseFieldText(text, countries);
    if (!out.length) { fieldInfo(`No usable airfields found in ${total} rows. Check the country filter and file format.`); return; }
    FIELDS = FIELDS.filter(f => f.m).concat(out);
    const ok = saveFields();
    fieldInfo(ok ? `Imported ${out.length} airfields (from ${total} rows).` :
      `Imported ${out.length} airfields but this browser would not store them. Try a narrower country filter.`);
  } catch (e) {
    fieldInfo('Import failed: ' + e.message);
  }
}

function addField() {
  const n = $('fName').value.trim(), id = $('fId').value.trim();
  const lat = parseFloat($('fLat').value), lon = parseFloat($('fLon').value);
  if (!n || isNaN(lat) || isNaN(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    fieldInfo('Enter a name plus latitude and longitude in decimal degrees (e.g. 52.1234 and -1.2345).');
    return;
  }
  FIELDS.push({ n, id, lat, lon, e: '', m: 1 });
  saveFields();
  ['fName', 'fId', 'fLat', 'fLon'].forEach(i => { $(i).value = ''; });
  fieldInfo(`Added ${n}.`);
}

// ---------- wiring ----------
$('btnDiv').addEventListener('click', () => { NAV.showDiv = !NAV.showDiv; navRender(); });
$('selPhase').addEventListener('change', e => {
  NAV.override = e.target.value === 'auto' ? null : e.target.value;
  NAV.phase = NAV.override || NAV.autoPhase;
  navRender();
});
$('fileIn').addEventListener('change', e => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ''; });
$('fAdd').addEventListener('click', addField);
$('fClear').addEventListener('click', () => {
  if (confirm('Delete all stored airfields?')) { FIELDS = []; saveFields(); fieldInfo('All airfields removed.'); }
});
fieldInfo('');
navRender();
