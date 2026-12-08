'use strict';
// Suggested radio call: editable text with live-updating values. Loaded after guide.js.
// Uses: S, cfg, saveCfg, GD, FIELDS, ff, nearestFields, refPosition, distBrg, ddm, FT, esc, $, p3,
//       w360, toMagIf, hasVar, compassOk, toTrue, measured

const CALL = { edited: false, ovOpen: false, key: 'gpswatch.call' };
const callEl = $('callTxt');
const CARD8 = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
const card8 = d => CARD8[Math.round(w360(d) / 45) % 8];
const phSpan = t => `<span class="ph">(${t})</span>`;
const LV = k => `<span class="live" contenteditable="false" data-f="${k}"></span>`;
const LIVE_PH = { pos: 'position', ago: 'time', alt: 'altitude', dir: 'direction', hdg: 'heading', af: 'airfield', dist: 'distance', miles: 'miles', station: 'station' };

function callTemplate() {
  const dd = cfg.callTo !== 'field';
  const cs = (cfg.acPrefix ? esc(cfg.acPrefix) + ' ' : '') + (cfg.callsign ? esc(cfg.callsign) : phSpan('callsign')) + (cfg.acType ? ', ' + esc(cfg.acType) : '');
  const pob = (cfg.pob ? esc(cfg.pob) : phSpan('POB')) + ' on board';
  const station = dd ? 'Distress and Diversion' : LV('station');
  const proc = `${dd ? 'Requesting advice, in the meantime proceeding' : 'Proceeding'} ${LV('dir')}, heading ${LV('hdg')}, towards ${LV('af')}, estimated ${LV('dist')} <span class="live" contenteditable="false" data-f="miles"></span>.`;
  const req = dd ? '' : '<br>Request QDM and joining instructions.';
  return `PAN PAN, PAN PAN, PAN PAN.<br>${station}, ${cs}.<br>Lost GPS and navigation aids.<br>` +
    `Last known position ${LV('pos')}, ${LV('ago')}, altitude approximately ${LV('alt')} feet.<br>` +
    `${pob}.<br><span class="sm">${proc}${req}</span>`;
}

function curHeadingTrue(now) {
  if (compassOk(now)) return w360(toTrue(GD.comp.h) + GD.cOffH);
  const d = GD.dr;
  if (d && d.v) return d.v.hdg != null ? d.v.hdg : d.v.trk;
  const m = measured(now);
  if (m) return m.trk;
  if (S.last && S.last.hdg != null && !isNaN(S.last.hdg)) return S.last.hdg;
  return null;
}

// degrees and minutes to one decimal place, e.g. "N 51 34.9 W 2 34.6"
function ddmShort(lat, lon) {
  const one = (v, pos, neg) => {
    const a = Math.abs(v); let d = Math.floor(a), m = Math.round((a - d) * 600) / 10;
    if (m >= 60) { d += 1; m = 0; }
    return `${v >= 0 ? pos : neg} ${d} ${m.toFixed(1).padStart(4, '0')}`;
  };
  return one(lat, 'N', 'S') + ' ' + one(lon, 'E', 'W');
}
const thousands = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

function callValues(now) {
  const v = {}, l = S.last;
  const a = GD.good || (l ? { lat: l.lat, lon: l.lon, at: l.at, alt: l.alt } : null);
  if (a) {
    const ll = ddmShort(a.lat, a.lon);
    let near = null;                 // only a real ICAO-coded airfield (four letters, e.g. EGHA) is used as the reference place
    for (const f of FIELDS) { if (f.m || !/^[A-Z]{4}$/.test(String(f.id || ''))) continue; const d = distBrg(a.lat, a.lon, f.lat, f.lon); if (!near || d.nm < near.nm) near = { f, nm: d.nm }; }
    let rel = '';
    if (near) {
      const r = distBrg(near.f.lat, near.f.lon, a.lat, a.lon);
      rel = r.nm < 1 ? `within 1 mile of ${near.f.n}` : `${Math.round(r.nm)} mile${Math.round(r.nm) === 1 ? '' : 's'} ${card8(r.brg)} of ${near.f.n}`;
    }
    v.pos = (rel ? esc(rel) + ', ' : '') + `<span class="ll">${esc(ll)}</span>`;   // HTML: the coordinates are shown slightly larger
    const mins = Math.floor((now - a.at) / 60000);
    v.ago = mins < 1 ? 'less than a minute ago' : `${mins} minute${mins === 1 ? '' : 's'} ago`;
    const alt = a.alt != null ? a.alt : (l ? l.alt : null);
    if (alt != null) v.alt = thousands(Math.max(0, Math.round(alt * FT / 100) * 100));
  }
  const h = curHeadingTrue(now);
  if (h != null) { const d = toMagIf(h); v.dir = card8(d); v.hdg = p3(d) + (hasVar() ? ' magnetic' : ' true'); }
  const ref = refPosition(now);
  let tf = GD.target;
  if (!tf && ref && FIELDS.length) { const n = nearestFields(ref, 20000, 1)[0]; if (n) tf = n.f; }
  if (tf) {
    v.af = tf.n; v.station = tf.n;
    if (ref) { v.dist = String(Math.max(1, Math.round(distBrg(ref.lat, ref.lon, tf.lat, tf.lon).nm))); v.miles = v.dist === '1' ? 'mile' : 'miles'; }
  }
  v.tf = tf;
  return v;
}

function setLive() {
  const now = Date.now(), v = callValues(now);
  callEl.querySelectorAll('.live').forEach(el => {
    const k = el.dataset.f, val = v[k];
    const empty = val == null || val === '';
    const txt = empty ? '(' + (LIVE_PH[k] || k) + ')' : val;
    if (k === 'pos' && !empty) { if (el.dataset.h !== txt) { el.innerHTML = txt; el.dataset.h = txt; } }
    else { if (el.textContent !== txt || el.dataset.h) { el.textContent = txt; el.dataset.h = ''; } }
    el.classList.toggle('ph', empty);
  });
  const tf = v.tf, fq = tf ? ffs(tf) : '';
  const fl = `Emergency frequency 121.500` + (tf ? ` · ${tf.n}: ${fq ? fq + ' MHz' : 'no frequency stored (add it under Airfields)'}` : '');
  $('cFreq').textContent = fl;
  // big frequency buttons above the map
  const dd = cfg.callTo !== 'field';
  $('fbOne').classList.toggle('fld', !dd);
  $('fbName').textContent = dd ? 'Distress & Diversion' : (tf ? afShort(tf) : 'Diversion airfield');
  $('fbVal').textContent = dd ? '121.500' : (tf ? (fq || 'no freq') : '–');
  $('fbSw').textContent = dd ? 'tap to switch to diversion airfield' : 'tap to switch to Distress & Diversion';
  if (CALL.ovOpen) {
    $('ovTxt').innerHTML = callEl.innerHTML;
    $('ovFq').textContent = tf && fq ? fq : '–';
    $('ovAf').textContent = tf ? '= ' + tf.n : '';
  }
}

// ---------- read-out panel over the top of the screen ----------
function markOv() { $('ovDD').classList.toggle('on', cfg.callTo !== 'field'); $('ovFld').classList.toggle('on', cfg.callTo === 'field'); }
function openOv() { CALL.ovOpen = true; $('callOv').style.display = 'block'; markOv(); setLive(); $('callOv').scrollTop = 0; }
function closeOv() { CALL.ovOpen = false; $('callOv').style.display = 'none'; }
function setCallTo(val) {
  if (val === (cfg.callTo || 'dd')) return true;
  if (CALL.edited && !confirm('Replace your edited text with the suggested text for this option?')) return false;
  cfg.callTo = val; saveCfg(); $('cTo').value = val; regenCall(); markOv();
  return true;
}

function regenCall() {
  callEl.innerHTML = callTemplate();
  CALL.edited = false;
  try { localStorage.removeItem(CALL.key); } catch (e) {}
  $('cNote').textContent = '';
  setLive();
}

function saveCall() {
  try { localStorage.setItem(CALL.key, JSON.stringify({ html: callEl.innerHTML })); } catch (e) {}
}

// ---------- wiring ----------
callEl.addEventListener('input', () => {
  CALL.edited = true;
  // a grey bracket that has been typed over becomes normal text
  const s = getSelection();
  if (s && s.anchorNode) {
    const el = s.anchorNode.nodeType === 3 ? s.anchorNode.parentElement : s.anchorNode;
    const ph = el && el.closest ? el.closest('.ph:not(.live)') : null;
    if (ph && !/^\(.*\)$/.test(ph.textContent)) ph.classList.remove('ph');
  }
  saveCall();
});
callEl.addEventListener('click', e => {
  const p = e.target.closest('.ph:not(.live)');
  if (p) { const r = document.createRange(); r.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
});
$('cReset').addEventListener('click', () => {
  if (!CALL.edited || confirm('Replace your edited text with the suggested text?')) regenCall();
});
$('cTo').addEventListener('change', e => { if (!setCallTo(e.target.value)) e.target.value = cfg.callTo || 'dd'; });
$('ovDD').addEventListener('click', () => setCallTo('dd'));
$('ovFld').addEventListener('click', () => setCallTo('field'));
$('ovClose').addEventListener('click', closeOv);
$('fbOne').addEventListener('click', () => setCallTo(cfg.callTo === 'field' ? 'dd' : 'field'));
$('ovEdit').addEventListener('click', () => { closeOv(); if (typeof openRadioDrawer === 'function') openRadioDrawer(); });
$('ovOpen').addEventListener('click', openOv);
function inputsChanged() {
  cfg.callsign = $('cCs').value.trim().toUpperCase(); cfg.pob = $('cPob').value.trim();
  cfg.acType = $('cType').value.trim(); cfg.acPrefix = $('cPre').value.trim(); saveCfg();
  if (!CALL.edited) regenCall(); else $('cNote').textContent = 'The text below has been edited by hand: press "Reset to suggested text" to use the new callsign/POB.';
}
$('cCs').addEventListener('input', inputsChanged);
$('cPob').addEventListener('input', inputsChanged);
$('cType').addEventListener('input', inputsChanged);
$('cPre').addEventListener('input', inputsChanged);

$('cCs').value = cfg.callsign || ''; $('cPob').value = cfg.pob || ''; $('cType').value = cfg.acType || ''; $('cPre').value = cfg.acPrefix || ''; $('cTo').value = cfg.callTo || 'dd'; markOv();
let stored = null;
try { stored = JSON.parse(localStorage.getItem(CALL.key) || 'null'); } catch (e) {}
if (stored && stored.html) { callEl.innerHTML = stored.html; CALL.edited = true; } else callEl.innerHTML = callTemplate();
setLive();

// refresh values every second; offer the read-out button while monitoring (highlighted when GPS is degraded)
setInterval(() => {
  setLive();
  const running = !!S.running, bad = !!(running && S.level >= 2);
  $('btnCallJump').style.background = bad ? '#7a2a10' : '';
  $('btnCallJump').style.visibility = running ? 'visible' : 'hidden';
}, 1000);
