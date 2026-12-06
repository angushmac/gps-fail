'use strict';

const $ = id => document.getElementById(id);
const LEVELS = ['GPS GOOD', 'WEAKENING', 'GPS POOR', 'GPS LOST'];

// ---------- settings ----------
const DEFAULTS = {
  warnAcc: 30, poorAcc: 100,
  warnGap: 5, poorGap: 10, lostGap: 20,
  acquire: 60,
  hdgRef: 'T', climbTas: 80, cruiseTas: 97, cruiseTol: 5, descTas: 105, speedsIas: false,
  divRadius: 100, divCount: 5, magVar: null, mapRange: 'auto', drMode: 'cruise', callsign: '', pob: '', callTo: 'dd', acType: '', acPrefix: '',
  sound: true, speech: true, vibrate: true
};
let cfg = loadCfg();
function loadCfg() {
  try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('gpswatch.cfg') || '{}')); }
  catch (e) { return Object.assign({}, DEFAULTS); }
}
function saveCfg() {
  try { localStorage.setItem('gpswatch.cfg', JSON.stringify(cfg)); } catch (e) {}
}

// ---------- state ----------
const S = {
  running: false, watchId: null, startedAt: 0, lastFixAt: 0, last: null,
  samples: [], track: [], drTrack: [], drNotes: [], drMarks: [], fixes: 0, errors: 0, lastErr: null,
  level: 0, lowerSince: 0, lastAlertAt: 0, override: null,
  acquiring: false, reasons: [], gap: 0, wake: null, lagBase: null, lastTs: 0, stale: 0, staleRun: 0, sim: false, truth: null
};

// ---------- helpers ----------
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const median = a => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const pad = n => String(n).padStart(2, '0');
const hhmmss = t => { const d = new Date(t); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };

function ddm(v, pos, neg, wide) {
  const h = v >= 0 ? pos : neg, a = Math.abs(v), d = Math.floor(a), m = (a - d) * 60;
  return `${h} ${String(d).padStart(wide ? 3 : 2, '0')}°${m.toFixed(3).padStart(6, '0')}'`;
}
function fmtPos(lat, lon) { return `${ddm(lat, 'N', 'S', false)}<br>${ddm(lon, 'E', 'W', true)}`; }

function destPoint(lat, lon, brgDeg, distM) {
  const R = 6371000, d = distM / R, b = brgDeg * Math.PI / 180;
  const p1 = lat * Math.PI / 180, l1 = lon * Math.PI / 180;
  const p2 = Math.asin(Math.sin(p1) * Math.cos(d) + Math.cos(p1) * Math.sin(d) * Math.cos(b));
  const l2 = l1 + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(p1), Math.cos(d) - Math.sin(p1) * Math.sin(p2));
  return [p2 * 180 / Math.PI, ((l2 * 180 / Math.PI + 540) % 360) - 180];
}

function log(text) {
  const el = $('log');
  if (el.firstChild && el.firstChild.textContent === 'No events yet') el.innerHTML = '';
  const d = document.createElement('div');
  d.textContent = hhmmss(Date.now()) + '  ' + text;
  el.prepend(d);
  while (el.children.length > 60) el.lastChild.remove();
}

function showMsg(t) { $('msg').textContent = t || ''; }

// ---------- audio / speech / vibration ----------
let actx = null;
function initAudio() {
  try {
    actx = actx || new (window.AudioContext || window.webkitAudioContext)();
    if (actx.state === 'suspended') actx.resume();
  } catch (e) {}
}
function beep(freq, start, dur, type, vol) {
  if (!actx) return;
  type = type || 'square'; vol = vol == null ? 0.35 : vol;
  const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime + start;
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(vol, t + 0.01);
  g.gain.setValueAtTime(vol, t + dur - 0.02);
  g.gain.linearRampToValueAtTime(0, t + dur);
  o.connect(g); g.connect(actx.destination);
  o.start(t); o.stop(t + dur + 0.02);
}
function playPattern(l) {
  if (l === 1) { [0, 0.3].forEach(s => beep(660, s, 0.2)); }
  else if (l === 2) { [0, 0.25, 0.5].forEach(s => beep(880, s, 0.18)); }
  else if (l === 3) { for (let i = 0; i < 6; i++) beep(i % 2 ? 660 : 990, i * 0.22, 0.2); }
  else if (l === 'ok') { beep(523, 0, 0.15, 'sine'); beep(784, 0.18, 0.25, 'sine'); }
}
function speak(text, delayMs) {
  if (!('speechSynthesis' in window)) return;
  setTimeout(() => {
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.rate = 0.95; u.volume = 1;
      speechSynthesis.speak(u);
    } catch (e) {}
  }, delayMs || 0);
}
function vibrate(p) { if (cfg.vibrate && navigator.vibrate) navigator.vibrate(p); }

function fireAlert(l) {
  S.lastAlertAt = Date.now();
  const txt = ['', 'GPS signal weakening', 'GPS signal poor. Do not rely on GPS.', 'GPS signal lost'][l];
  if (cfg.sound) playPattern(l);
  vibrate([[], [200, 100, 200], [400, 150, 400, 150, 400], [800, 200, 800, 200, 800]][l]);
  if (cfg.speech) speak(txt, cfg.sound ? 1400 : 0);
}
function fireRecovered() {
  S.lastAlertAt = Date.now();
  if (cfg.sound) playPattern('ok');
  vibrate([150]);
  if (cfg.speech) speak('GPS signal recovered', cfg.sound ? 600 : 0);
}

// ---------- wake lock ----------
async function requestWake() {
  try {
    if ('wakeLock' in navigator) {
      S.wake = await navigator.wakeLock.request('screen');
      S.wake.addEventListener('release', () => { S.wake = null; });
    }
  } catch (e) {}
}
// A phone call, another app, a notification shade or a screen lock can pause web pages. When the app is back on screen it
// carries on by itself: it restarts the position feed, re-takes the screen wake lock, and gives the GPS a few seconds to
// deliver a fresh fix before judging it (the time away is not mistaken for a GPS failure).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { if (S.running) S.hiddenAt = Date.now(); return; }
  if (!S.running) return;
  const now = Date.now(), away = S.hiddenAt ? (now - S.hiddenAt) / 1000 : 0;
  S.hiddenAt = 0;
  if (!S.wake) requestWake();
  if (actx && actx.state === 'suspended') { try { actx.resume(); } catch (e) {} }
  if (away >= 3) {
    S.lagBase = null; S.staleRun = 0; S.resumedAt = now;
    if (!S.sim) { S.lowerSince = 0; S.level = 0; S.reasons = []; S.lastAlertAt = now; }   // start judging afresh (but never cancel a running simulation)
    if (S.watchId != null) navigator.geolocation.clearWatch(S.watchId);
    S.watchId = navigator.geolocation.watchPosition(onFix, onErr, { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 });
    if (typeof guideResume === 'function') guideResume(away);
    log(`Back on screen after ${gapTxt(away)} away: monitoring resumed (nothing was monitored while away)`);
    showMsg(`Monitoring resumed after ${gapTxt(away)} away. The app cannot watch the GPS while it is hidden.`);
    setTimeout(() => { if (S.resumedAt === now) showMsg(''); }, 15000);
  }
});

// ---------- geolocation ----------
function start() {
  if (!('geolocation' in navigator)) { showMsg('This browser has no Geolocation support.'); return; }
  showMsg('');
  initAudio();
  requestWake();
  S.running = true;
  S.startedAt = Date.now();
  S.lastFixAt = 0; S.last = null; S.samples = []; S.track = []; S.maxGs = 0; S.drTrack = []; S.drNotes = []; S.drMarks = [];
  S.fixes = 0; S.errors = 0; S.lastErr = null; S.lagBase = null; S.lastTs = 0; S.stale = 0; S.staleRun = 0;
  S.level = 0; S.lowerSince = 0; S.lastAlertAt = 0; S.resumedAt = 0; S.hiddenAt = 0;
  if (typeof navReset === 'function') navReset();
  if (typeof tracksBegin === 'function') tracksBegin();
  if (typeof guideReset === 'function') guideReset();
  S.watchId = navigator.geolocation.watchPosition(onFix, onErr, {
    enableHighAccuracy: true, maximumAge: 0, timeout: 15000
  });
  log('Monitoring started');
  evaluate();
}

function stop() {
  if (S.watchId != null) navigator.geolocation.clearWatch(S.watchId);
  S.watchId = null; S.running = false; S.level = 0; S.reasons = [];
  if (S.wake) { try { S.wake.release(); } catch (e) {} S.wake = null; }
  if (typeof tracksEnd === 'function') tracksEnd();
  log('Monitoring stopped');
  evaluate();
}

function onFix(p) {
  const now = Date.now(), c = p.coords;
  // test mode: pretend GPS has failed, but remember where we really are so dead reckoning can be checked
  if (S.sim) {
    S.truth = { lat: c.latitude, lon: c.longitude, at: now };
    addTrackPoint(p, now);           // the real position is still recorded, so the track has no gap
    return;
  }
  // Ignore repeated or stale positions that some phones keep re-delivering when the receiver has lost the signal.
  const ts = p.timestamp || now, lag = Math.max(0, now - ts);
  if (S.lagBase == null || lag < S.lagBase) S.lagBase = lag;
  // exact repeat of the previous fix: not a new measurement
  if (ts === S.lastTs && S.last && c.latitude === S.last.lat && c.longitude === S.last.lon) { S.stale++; evaluate(); return; }
  // much older than the usual delivery delay: ignore, but if it persists for 5 fixes assume the phone clock jumped and re-baseline
  if (lag - S.lagBase > 8000) {
    if (++S.staleRun < 5) { S.stale++; evaluate(); return; }
    S.lagBase = lag;
  }
  S.staleRun = 0; S.lastTs = ts;
  if (c.speed != null && c.speed * KT > (S.maxGs || 0)) S.maxGs = c.speed * KT;   // fastest ground speed seen this session
  S.lastFixAt = now; S.fixes++; S.lastErr = null;
  S.last = {
    lat: c.latitude, lon: c.longitude, acc: c.accuracy, alt: c.altitude,
    spd: c.speed, hdg: c.heading, at: now
  };
  S.samples.push({ t: now, acc: c.accuracy });
  if (typeof navOnFix === 'function') navOnFix(p, now);
  if (typeof guideOnFix === 'function') guideOnFix(p, now);
  while (S.samples.length && now - S.samples[0].t > 600000) S.samples.shift();
  addTrackPoint(p, now);
  evaluate();
}

// One clock for the whole track: a point is recorded only if it is later than the previous one, so the saved
// file is always in chronological order (some phones re-deliver an older cached position after a pause).
function addTrackPoint(p, now) {
  const c = p.coords, ts = p.timestamp || now, prev = S.track[S.track.length - 1];
  if (prev && ts <= prev[0]) return false;
  S.track.push([ts, c.latitude, c.longitude, c.altitude, c.accuracy, c.speed]);
  if (typeof tracksOnFix === 'function') tracksOnFix(S.track[S.track.length - 1]);
  return true;
}

function onErr(err) {
  S.errors++; S.lastErr = err;
  if (err.code === 1) {
    showMsg('Location permission denied. Allow location access for this site in your browser settings, then tap Start.');
    stop();
    return;
  }
  evaluate();
}

// ---------- signal evaluation ----------
function trend() {
  const now = Date.now();
  const recent = S.samples.filter(s => now - s.t <= 15000).map(s => s.acc);
  const base = S.samples.filter(s => now - s.t > 45000 && now - s.t <= 600000).map(s => s.acc);
  if (recent.length < 3 || base.length < 10) return null;
  const r = mean(recent), b = median(base);
  if (r > b * 1.75 && r - b >= 8) return `Accuracy worsening: about ${Math.round(b)} m to ${Math.round(r)} m`;
  return null;
}

const MAX_ALERTS = 3;   // each warning is given this many times, then falls silent until the level changes
const gapTxt = g => g < 90 ? Math.round(g) + ' s' : Math.round(g / 60) + ' min';

function evaluate() {
  const now = Date.now();
  let lvl = 0, reasons = [], acquiring = false, testing = false;

  if (S.override && now < S.override.until) {
    testing = true; lvl = S.override.level; reasons = ['TEST: simulated condition'];
  } else {
    S.override = null;
    if (!S.running) {
      S.level = 0; S.reasons = []; S.acquiring = false; render(); return;
    }
    const ref = Math.max(S.lastFixAt || S.startedAt, S.resumedAt || 0);
    const gap = (now - ref) / 1000;
    S.gap = gap;
    if (!S.lastFixAt && gap < cfg.acquire) {
      acquiring = true;
    } else {
      if (gap >= cfg.lostGap) { lvl = 3; reasons.push(`No GPS fix for ${gapTxt(gap)}`); }
      else if (gap >= cfg.poorGap) { lvl = 2; reasons.push(`No GPS fix for ${gapTxt(gap)}`); }
      else if (gap >= cfg.warnGap) { lvl = 1; reasons.push(`No GPS update for ${gapTxt(gap)}`); }

      const acc = S.last ? S.last.acc : null;
      if (acc != null && gap < cfg.lostGap) {
        if (acc >= cfg.poorAcc) { lvl = Math.max(lvl, 2); reasons.push(`Accuracy poor: ±${Math.round(acc)} m`); }
        else if (acc >= cfg.warnAcc) { lvl = Math.max(lvl, 1); reasons.push(`Accuracy reduced: ±${Math.round(acc)} m`); }
        const tr = trend();
        if (tr) { lvl = Math.max(lvl, 1); reasons.push(tr); }
      }
      if (S.lastErr && gap >= cfg.warnGap) {
        reasons.push('Receiver: ' + (S.lastErr.code === 3 ? 'timed out waiting for position' : 'position unavailable'));
      }
    }
  }

  // hysteresis: hold the higher warning for 5 s after conditions improve
  if (!testing && lvl < S.level) {
    if (!S.lowerSince) S.lowerSince = now;
    if (now - S.lowerSince < 5000) { lvl = S.level; reasons = ['Signal recovering… holding warning']; }
    else S.lowerSince = 0;
  } else {
    S.lowerSince = 0;
  }

  const prev = S.level;
  S.level = lvl; S.acquiring = acquiring; S.reasons = reasons;

  if (lvl > prev) { S.alertN = 1; fireAlert(lvl); log(`${LEVELS[lvl]}: ${reasons.join('; ')}`); }
  else if (lvl === 0 && prev > 0) { S.alertN = 0; fireRecovered(); log('GPS signal recovered'); }
  else if (lvl < prev) { S.alertN = 1; log(`Improved to ${LEVELS[lvl]}`); }
  else if (lvl >= 1) {
    const every = lvl === 3 ? 6000 : lvl === 2 ? 12000 : 30000;
    // repeat the warning only a few times: after that the on-screen status says it all and the pilot is left in peace
    if (now - S.lastAlertAt >= every && (S.alertN || 0) < MAX_ALERTS) { S.alertN = (S.alertN || 0) + 1; fireAlert(lvl); }
  }
  render();
}

// ---------- rendering ----------
function render() {
  const st = $('status'), now0 = Date.now();
  st.className = '';
  if (!S.running && !S.override) {
    $('sBig').textContent = 'READY';
    $('sSub').textContent = S.track.length ? 'Stopped. Your flight is saved under Saved tracks.' : 'Tap Start to begin';
  } else if (S.acquiring) {
    st.classList.add('acq');
    $('sBig').textContent = 'ACQUIRING';
    $('sSub').textContent = 'Waiting for first GPS fix…';
  } else {
    st.classList.add('lv' + S.level);
    // once compass dead-reckoning guidance is on screen: calmer flashing and a clearer title
    const drc = typeof GD !== 'undefined' && S.level >= 2 && GD.target && GD.dr && compassOk(now0);
    if (drc) st.classList.add('slow');
    $('sBig').textContent = drc ? 'DR by COMPASS' : LEVELS[S.level];
    $('sSub').textContent = S.level === 0 ? 'Signal steady' : S.reasons.join(' · ');
  }

  const l = S.last, now = Date.now();
  $('vAcc').textContent = l ? Math.round(l.acc) : '–';
  $('vAge').textContent = S.lastFixAt ? Math.round((now - S.lastFixAt) / 1000) : '–';
  $('vSpd').textContent = l && l.spd != null ? (l.spd * 1.94384).toFixed(0) : '–';
  $('vHdg').textContent = l && l.hdg != null && !isNaN(l.hdg) ? String(Math.round(l.hdg)).padStart(3, '0') : '–';
  $('vAlt').textContent = l && l.alt != null ? Math.round(l.alt * 3.28084) : '–';
  $('vCnt').textContent = S.fixes;
  $('sCnt').textContent = S.running ? `${S.fixes} fixes · ${S.errors} err` + (l ? ` · ±${Math.round(l.acc)} m` : '') + (S.lastFixAt ? ` · ${Math.round((now - S.lastFixAt) / 1000)} s ago` : '') : '';
  $('vErr').textContent = S.errors;
  $('pos').innerHTML = l ? `${fmtPos(l.lat, l.lon)}<br><span class="note">fix at ${hhmmss(l.at)}</span>` : '–';

  // dead reckoning estimate (calculated in guide.js) when signal is poor/lost
  const dr = $('dr');
  const est = typeof drEstimate === 'function' ? drEstimate() : null;
  document.querySelectorAll('.rt').forEach(e => { e.style.display = S.running && est ? 'none' : ''; });   // stale GPS tiles give way to the estimate
  if (S.running && est) {
    dr.style.display = 'block';
    const sec = Math.max(0, (Date.now() - est.t0) / 1000);
    $('drH').textContent = 'No fix since ' + (sec < 90 ? Math.round(sec) + ' s' : Math.round(sec / 60) + ' min') + ' · estimated position (DR)';
    $('drPos').innerHTML = fmtPos(est.lat, est.lon);
    $('drNote').textContent = est.note;
  } else {
    dr.style.display = 'none';
  }

  $('btnStart').style.display = S.running ? 'none' : '';
  $('btnStop').style.display = S.running ? '' : 'none';
  drawChart();
  if (typeof navRender === 'function') navRender();
}

function drawChart() {
  const cv = $('chart'), dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const g = cv.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const now = Date.now(), span = 300000;
  const pts = S.samples.filter(s => now - s.t <= span);
  const maxY = Math.max(cfg.poorAcc * 1.25, ...pts.map(p => p.acc));
  const X = t => w - ((now - t) / span) * w;
  const Y = a => h - 4 - (Math.min(a, maxY) / maxY) * (h - 8);

  // gap shading
  if (S.running && S.lastFixAt && (now - S.lastFixAt) / 1000 >= cfg.warnGap) {
    g.fillStyle = 'rgba(214,40,40,.25)';
    g.fillRect(X(S.lastFixAt), 0, w - X(S.lastFixAt), h);
  }
  // thresholds
  g.setLineDash([4, 4]); g.lineWidth = 1;
  [[cfg.warnAcc, '#e6a100'], [cfg.poorAcc, '#e8590c']].forEach(([v, c]) => {
    g.strokeStyle = c; g.beginPath(); g.moveTo(0, Y(v)); g.lineTo(w, Y(v)); g.stroke();
  });
  g.setLineDash([]);
  // line
  if (pts.length) {
    g.strokeStyle = '#6aa9ff'; g.lineWidth = 2; g.beginPath();
    pts.forEach((p, i) => { const x = X(p.t), y = Y(p.acc); i ? g.lineTo(x, y) : g.moveTo(x, y); });
    g.stroke();
  }
}

// ---------- test mode ----------
function runTest() {
  initAudio();
  log('Alert test started');
  [1, 2, 3].forEach((lv, i) => setTimeout(() => {
    S.override = { level: lv, until: Date.now() + 3500 };
    evaluate();
  }, i * 4000));
  setTimeout(() => { S.override = null; evaluate(); }, 3 * 4000 + 100);
}

// ---------- wiring ----------
document.querySelectorAll('[data-k]').forEach(el => {
  const k = el.dataset.k;
  if (el.type === 'checkbox') el.checked = !!cfg[k]; else el.value = cfg[k];
  el.addEventListener('change', () => {
    cfg[k] = el.type === 'checkbox' ? el.checked : (parseFloat(el.value) || DEFAULTS[k]);
    saveCfg();
  });
});
$('btnStart').addEventListener('click', start);
$('btnStop').addEventListener('click', () => { if (confirm('Stop GPS monitoring?')) stop(); });
$('btnTest').addEventListener('click', runTest);

function netState() {
  const n = $('net');
  n.textContent = navigator.onLine ? 'online' : 'offline (OK)';
}
window.addEventListener('online', netState);
window.addEventListener('offline', netState);
netState();

setInterval(evaluate, 1000);
window.addEventListener('resize', drawChart);
render();

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').then(r => { try { r.update(); } catch (e) {} }).catch(() => {});
    // a newer copy of the app has been installed: switch to it (only when not monitoring)
    let had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !S.running) location.reload(); had = true; });
  });
}
