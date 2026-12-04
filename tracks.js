'use strict';
// Saved tracks (IndexedDB), storage info, backup/restore, battery chip.
// Loaded after app.js and nav.js (uses S, cfg, DEFAULTS, saveCfg, $, pad, log, beep, speak, playPattern,
// FIELDS, saveFields, distBrg, esc, FT).

const CHUNK = 300;                       // points per stored chunk
const CAN_SHARE = !!(navigator.share && navigator.canShare);
const rp = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// ---------- database ----------
const dbReady = new Promise(res => {
  try {
    const rq = indexedDB.open('gpswatch', 1);
    rq.onupgradeneeded = () => {
      const d = rq.result;
      d.createObjectStore('tracks', { keyPath: 'id' });
      d.createObjectStore('chunks', { keyPath: ['tid', 'idx'] });
    };
    rq.onsuccess = () => res(rq.result);
    rq.onerror = rq.onblocked = () => res(null);
  } catch (e) { res(null); }
});

function dbDo(stores, mode, fn) {
  return dbReady.then(db => {
    if (!db) throw new Error('Storage unavailable');
    const t = db.transaction(stores, mode);
    const done = new Promise((res, rej) => {
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error || new Error('aborted'));
    });
    return Promise.all([fn(t), done]).then(a => a[0]);
  });
}

const listTracks = () => dbDo(['tracks'], 'readonly', t => rp(t.objectStore('tracks').getAll()))
  .then(a => a.sort((x, y) => y.start - x.start));
const getTrack = id => dbDo(['tracks'], 'readonly', t => rp(t.objectStore('tracks').get(id)));
const putMeta = m => dbDo(['tracks'], 'readwrite', t => { t.objectStore('tracks').put(m); });

async function loadPts(id) {
  const ch = await dbDo(['chunks'], 'readonly', t => rp(t.objectStore('chunks').getAll(IDBKeyRange.bound([id, 0], [id, 1e9]))));
  ch.sort((a, b) => a.idx - b.idx);
  const out = [];
  ch.forEach(c => c.pts.forEach(p => out.push(p)));
  return out;
}

function deleteTrack(id) {
  return dbDo(['tracks', 'chunks'], 'readwrite', t => {
    t.objectStore('tracks').delete(id);
    t.objectStore('chunks').delete(IDBKeyRange.bound([id, 0], [id, 1e9]));
  });
}

function putTrack(meta, pts) {
  return dbDo(['tracks', 'chunks'], 'readwrite', t => {
    const cs = t.objectStore('chunks');
    for (let i = 0; i * CHUNK < pts.length; i++) cs.put({ tid: meta.id, idx: i, pts: pts.slice(i * CHUNK, (i + 1) * CHUNK) });
    t.objectStore('tracks').put(meta);
  });
}

// ---------- naming ----------
const pack = p => [p[0], +p[1].toFixed(6), +p[2].toFixed(6),
  p[3] == null ? null : Math.round(p[3] * 10) / 10,
  p[4] == null ? null : Math.round(p[4]),
  p[5] == null ? null : Math.round(p[5] * 10) / 10];

function nearestName(lat, lon, maxNm) {
  let best = null, bd = maxNm;
  for (const f of FIELDS) {
    const r = distBrg(lat, lon, f.lat, f.lon);
    if (r.nm < bd) { bd = r.nm; best = f; }
  }
  return best ? (best.id || best.n) : null;
}

function defaultName(first, last) {
  const d = new Date(first[0]);
  let s = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const a = nearestName(first[1], first[2], 2), b = nearestName(last[1], last[2], 2);
  if (a && b) s += a === b ? ` ${a} local` : ` ${a} to ${b}`;
  else if (a) s += ` from ${a}`;
  else if (b) s += ` to ${b}`;
  return s;
}

const fmtDur = ms => { const m = Math.max(1, Math.round(ms / 60000)); return m >= 60 ? Math.floor(m / 60) + 'h' + pad(m % 60) + 'm' : m + 'min'; };
const fmtBytes = b => b == null ? '?' : b < 1048576 ? Math.max(1, Math.round(b / 1024)) + ' KB' : (b / 1048576).toFixed(1) + ' MB';
const slug = s => String(s).replace(/:/g, '').replace(/[^\w.\-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 80) || 'track';

// ---------- recording ----------
const REC = { id: null, from: 0, dist: 0, maxAlt: null, last: null, timer: null };

function tracksBegin() {
  REC.id = Date.now(); REC.from = 0; REC.dist = 0; REC.maxAlt = null; REC.last = null;
  clearInterval(REC.timer);
  REC.timer = setInterval(() => flush(false), 30000);
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}
}

function tracksOnFix(pt) {
  if (REC.id == null) return;
  if (pt[3] != null && (REC.maxAlt == null || pt[3] > REC.maxAlt)) REC.maxAlt = pt[3];
  if (pt[4] == null || pt[4] <= 100) {
    if (REC.last && (pt[5] == null || pt[5] > 1.5)) {
      const r = distBrg(REC.last[1], REC.last[2], pt[1], pt[2]);
      if (r.nm < 3) REC.dist += r.nm;
    }
    REC.last = pt;
  }
}

function flush(final) {
  if (REC.id == null) return Promise.resolve();
  const pts = S.track, n = pts.length;
  if (n < 2) return Promise.resolve();
  const id = REC.id, last = Math.floor((n - 1) / CHUNK), from = REC.from;
  const chunks = [];
  for (let i = from; i <= last; i++) chunks.push({ tid: id, idx: i, pts: pts.slice(i * CHUNK, (i + 1) * CHUNK).map(pack) });
  const meta = { id, name: 'Recording…', start: pts[0][0], end: pts[n - 1][0], n, dist: REC.dist, maxAlt: REC.maxAlt, live: !final };
  if (S.drTrack && S.drTrack.length) {      // predicted (dead-reckoned) positions, kept with the track
    const r = v => v == null ? null : +v.toFixed(6);
    meta.dr = S.drTrack.map(p => [p[0], r(p[1]), r(p[2]), r(p[3]), r(p[4]), p[5] == null ? null : Math.round(p[5]), p[6] || 0]);
    meta.drNote = (S.drNotes || []).join(' | ');
    meta.drMarks = (S.drMarks || []).map(k => [k[0], +k[1].toFixed(6), +k[2].toFixed(6), k[3]]);
  }
  if (final) meta.name = defaultName(pts[0], pts[n - 1]);
  return dbDo(['tracks', 'chunks'], 'readwrite', t => {
    const cs = t.objectStore('chunks');
    chunks.forEach(c => cs.put(c));
    t.objectStore('tracks').put(meta);
  }).then(() => { REC.from = n % CHUNK === 0 ? last + 1 : last; }).catch(() => {});
}

function tracksEnd() {
  clearInterval(REC.timer);
  flush(true).then(() => { REC.id = null; renderTracks(); refreshStorage(); });
}

window.addEventListener('pagehide', () => { if (REC.id != null) flush(false); });

// ---------- GPX ----------
// Only strictly later points are written, so every viewer sees a clean chronological track.
function monotonic(pts) {
  const out = []; let last = -Infinity;
  [...pts].sort((a, b) => a[0] - b[0]).forEach(p => { if (p[0] > last) { out.push(p); last = p[0]; } });
  return out;
}
const gpxHead = '<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="GPS FAIL" xmlns="http://www.topografix.com/GPX/1/1">\n';
const iso = t => new Date(t).toISOString();
const trkXml = (name, desc, rows) => `<trk><name>${esc(name)}</name><desc>${esc(desc)}</desc><trkseg>\n${rows.join('\n')}\n</trkseg></trk>`;

function buildGPX(m, pts0) {
  const pts = monotonic(pts0);
  const desc = `${fmtDur(m.end - m.start)}, ${m.dist.toFixed(1)} nm, ${pts.length} points`;
  const rows = pts.map(p => `<trkpt lat="${p[1]}" lon="${p[2]}">${p[3] != null ? `<ele>${p[3]}</ele>` : ''}<time>${iso(p[0])}</time></trkpt>`);
  return gpxHead + `<metadata><name>${esc(m.name)}</name><desc>${esc(desc)}</desc><time>${iso(pts[0][0])}</time></metadata>\n` +
    trkXml(m.name, desc, rows) + '\n</gpx>';
}

// altitude (m) of the real GPS point nearest in time, so DR points carry <ele> like an ordinary track
function eleAt(pts, t) {
  let best = null, bd = Infinity;
  for (const p of pts) { if (p[3] == null) continue; const d = Math.abs(p[0] - t); if (d < bd) { bd = d; best = p[3]; } }
  return best;
}
const drPtXml = (p, ele, name) => `<trkpt lat="${p[1]}" lon="${p[2]}">${ele != null ? `<ele>${Math.round(ele * 10) / 10}</ele>` : ''}<time>${iso(p[0])}</time>${name || ''}</trkpt>`;
function drSummary(m, dr) {
  const t0 = dr[0][0], t1 = dr[dr.length - 1][0];
  let maxE = 0, endE = null;
  dr.forEach(p => { if (p[3] != null && p[6] !== 1) { const e = distBrg(p[1], p[2], p[3], p[4]).nm; if (e > maxE) maxE = e; endE = e; } });
  return `Dead reckoning ${fmtDur(t1 - t0)}, ${dr.length} predicted points.` +
    (endE != null ? ` Divergence from real position: max ${maxE.toFixed(2)} nm, at end ${endE.toFixed(2)} nm.` : '') +
    (m.drNote ? ' ' + m.drNote : '');
}

// Plain DR track: laid out exactly like an ordinary track file (one track, elevations, no waypoints or point names)
// so that map apps that open the ordinary file will open this one too.
function buildDrPlainGPX(m, pts0) {
  const dr = monotonic((m.dr || []).map(p => [p[0], p[1], p[2], p[3], p[4], p[5], p[6]]));
  const real = monotonic(pts0), name = m.name + ' DR';
  const desc = `Dead reckoning ${fmtDur(dr[dr.length - 1][0] - dr[0][0])}, ${dr.length} predicted points`;
  const rows = dr.map(p => drPtXml(p, eleAt(real, p[0])));
  return gpxHead + `<metadata><name>${esc(name)}</name><desc>${esc(desc)}</desc><time>${iso(dr[0][0])}</time></metadata>\n` +
    trkXml(name, desc, rows) + '\n</gpx>';
}

// DR + GPS compare file: predicted track, the real GPS track over the same period, start/end/launch markers, heading names.
function buildDrGPX(m, pts0) {
  const dr = monotonic((m.dr || []).map(p => [p[0], p[1], p[2], p[3], p[4], p[5], p[6]]));
  const t0 = dr[0][0], t1 = dr[dr.length - 1][0];
  const real = monotonic(pts0).filter(p => p[0] >= t0 - 5000 && p[0] <= t1 + 5000), all = monotonic(pts0);
  const desc = drSummary(m, dr);
  const drRows = dr.map(p => drPtXml(p, eleAt(all, p[0]), p[6] === 1 ? '<name>GPS fix (jump back)</name>' : p[5] != null ? `<name>hdg ${p[5]}</name>` : ''));
  const realRows = real.map(p => `<trkpt lat="${p[1]}" lon="${p[2]}">${p[3] != null ? `<ele>${p[3]}</ele>` : ''}<time>${iso(p[0])}</time></trkpt>`);
  const first = dr[0], last = dr[dr.length - 1];
  const marks = (m.drMarks || []).map(k => `<wpt lat="${k[1]}" lon="${k[2]}"><time>${iso(k[0])}</time><name>DR launched</name><desc>${esc(k[3])}</desc></wpt>`).join('\n');
  return gpxHead + `<metadata><name>${esc(m.name)} (DR + GPS)</name><desc>${esc(desc)}</desc><time>${iso(t0)}</time></metadata>\n` +
    `<wpt lat="${first[1]}" lon="${first[2]}"><time>${iso(first[0])}</time><name>DR start</name></wpt>\n` +
    (marks ? marks + '\n' : '') +
    `<wpt lat="${last[1]}" lon="${last[2]}"><time>${iso(last[0])}</time><name>DR end</name></wpt>\n` +
    trkXml('DR predicted', desc, drRows) + '\n' + (realRows.length ? trkXml('GPS actual', 'Recorded GPS positions over the same period', realRows) + '\n' : '') + '</gpx>';
}

function drFilename(m, cmp) {
  const d = m.dr || [], mins = d.length > 1 ? fmtDur(d[d.length - 1][0] - d[0][0]) : '';
  return cmp ? `${slug(m.name)}_DR_${mins}_with-GPS.gpx` : `${slug(m.name)}_DR_${mins}.gpx`;
}
function gpxFilename(m) { return `${slug(m.name)}_${fmtDur(m.end - m.start)}_${Math.round(m.dist)}nm.gpx`; }

async function deliver(blob, fname, mime, share) {
  if (share && CAN_SHARE) {
    try {
      const f = new File([blob], fname, { type: mime });
      if (navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: fname }); return true; }
    } catch (e) { if (e && e.name === 'AbortError') return false; }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = fname;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return true;
}

async function exportTrack(id, share, dr) {
  try {
    const m = await getTrack(id), pts = await loadPts(id);
    if (!m || !pts.length) { $('trkInfo').textContent = 'Nothing to export for that track.'; return; }
    if (dr) {
      if (!m.dr || m.dr.length < 2) { $('trkInfo').textContent = 'No dead-reckoning points were recorded for that track.'; return; }
      const cmp = dr === 'cmp';
      await deliver(new Blob([cmp ? buildDrGPX(m, pts) : buildDrPlainGPX(m, pts)], { type: 'application/gpx+xml' }), drFilename(m, cmp), 'application/gpx+xml', share);
      return;
    }
    await deliver(new Blob([buildGPX(m, pts)], { type: 'application/gpx+xml' }), gpxFilename(m), 'application/gpx+xml', share);
  } catch (e) { $('trkInfo').textContent = 'Export failed: ' + e.message; }
}

// ---------- track list UI ----------
async function recover(m) {
  const pts = await loadPts(m.id);
  if (pts.length > 1) { m.name = defaultName(pts[0], pts[pts.length - 1]); m.interrupted = true; }
  m.live = false;
  await putMeta(m);
}

async function renderTracks() {
  const el = $('trkList');
  let list;
  try {
    list = await listTracks();
    for (const m of list) if (m.live && m.id !== REC.id) await recover(m);
  } catch (e) {
    el.innerHTML = '<div class="note">Track storage is not available in this browser, so tracks cannot be saved.</div>';
    $('trkClear').style.display = 'none';
    return;
  }
  $('trkClear').style.display = list.length ? '' : 'none';
  const tot = list.reduce((s, m) => s + m.n * 55, 0);
  $('trkInfo').textContent = list.length
    ? `${list.length} saved track${list.length === 1 ? '' : 's'}, roughly ${fmtBytes(tot)} stored. Flights are saved automatically while monitoring runs.`
    : 'No saved tracks yet. Each flight is saved automatically while monitoring runs.';
  el.innerHTML = list.map(m => {
    const live = m.id === REC.id;
    const det = `${fmtDur(m.end - m.start)} · ${m.dist.toFixed(1)} nm · ${m.n} points · ~${fmtBytes(m.n * 55)}` +
      (m.maxAlt != null ? ` · max ${Math.round(m.maxAlt * FT)} ft GPS` : '') +
      (live ? ' · recording now' : '') + (m.interrupted ? ' · recovered after the app was closed' : '') + (m.dr && m.dr.length > 1 ? ` · DR log ${m.dr.length} pts` : ' · no DR log (dead reckoning did not run)');
    const btns = live ? '' : `<div class="tb">
      <button class="sec mini" data-act="save" data-id="${m.id}">Save GPX</button>
      ${m.dr && m.dr.length > 1 ? `<button class="sec mini" data-act="drsave" data-id="${m.id}">Save DR GPX</button><button class="sec mini" data-act="drcmp" data-id="${m.id}">DR + GPS GPX</button>` : ''}
      ${CAN_SHARE ? `<button class="sec mini" data-act="share" data-id="${m.id}">Share</button>` : ''}
      <button class="sec mini" data-act="rename" data-id="${m.id}">Rename</button>
      <button class="sec mini stop" data-act="del" data-id="${m.id}">Delete</button></div>`;
    return `<div class="tk"><div class="tn">${esc(m.name)}</div><div class="td">${esc(det)}</div>${btns}</div>`;
  }).join('');
}

$('trkList').addEventListener('click', async e => {
  const b = e.target.closest('button');
  if (!b) return;
  const id = Number(b.dataset.id), act = b.dataset.act;
  if (act === 'save') exportTrack(id, false);
  else if (act === 'drsave') exportTrack(id, false, true);      // saved like an ordinary track, so it can be opened in the same apps
  else if (act === 'drcmp') exportTrack(id, false, 'cmp');
  else if (act === 'share') exportTrack(id, true);
  else if (act === 'rename') {
    const m = await getTrack(id);
    const nn = m && prompt('Track name', m.name);
    if (nn && nn.trim()) { m.name = nn.trim().slice(0, 120); await putMeta(m); renderTracks(); }
  } else if (act === 'del') {
    const m = await getTrack(id);
    if (m && confirm(`Delete track "${m.name}"? This cannot be undone.`)) { await deleteTrack(id); renderTracks(); refreshStorage(); }
  }
});

$('trkClear').addEventListener('click', async () => {
  if (!confirm('Delete ALL saved tracks? This cannot be undone.')) return;
  for (const m of await listTracks()) if (m.id !== REC.id) await deleteTrack(m.id);
  renderTracks(); refreshStorage();
});

// ---------- storage info ----------
async function refreshStorage() {
  let txt = 'Storage estimate not available in this browser.';
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const e = await navigator.storage.estimate();
      txt = `This app is using about ${fmtBytes(e.usage)} (includes the app files themselves) of roughly ${fmtBytes(e.quota)} available.`;
    }
    if (navigator.storage && navigator.storage.persisted) {
      const p = await navigator.storage.persisted();
      txt += p ? ' Protected from automatic clean-up: yes.' : ' Protected from automatic clean-up: not confirmed.';
    }
  } catch (e) {}
  $('stInfo').textContent = txt;
}

$('stPersist').addEventListener('click', async () => {
  try {
    const ok = navigator.storage && navigator.storage.persist ? await navigator.storage.persist() : false;
    $('bkMsg').textContent = ok ? 'Done: the browser has agreed to keep this data.'
      : 'The browser did not grant this (common unless the app is installed to the home screen). Keep a backup file as well.';
  } catch (e) { $('bkMsg').textContent = 'Not supported here. Keep a backup file instead.'; }
  refreshStorage();
});

// ---------- backup / restore ----------
async function buildBackup(withTracks) {
  const b = { app: 'gps-watch', version: 3, created: new Date().toISOString(), cfg, fields: FIELDS, freqs: FREQS, datasets: DATASETS };
  if (withTracks) {
    b.tracks = [];
    for (const m of await listTracks()) if (!m.live) b.tracks.push({ meta: m, pts: await loadPts(m.id) });
  }
  return b;
}

async function doBackup(share) {
  const withTracks = $('bkTracks').checked;
  try {
    const b = await buildBackup(withTracks);
    const d = new Date();
    const fname = `gps-fail-backup_${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${withTracks ? '_with-tracks' : ''}.json`;
    const blob = new Blob([JSON.stringify(b)], { type: 'application/json' });
    if (await deliver(blob, fname, 'application/json', share)) {
      try { localStorage.setItem('gpswatch.lastBackup', String(Date.now())); } catch (e) {}
      $('bkMsg').textContent = `Backup made: ${fname} (${fmtBytes(blob.size)}). Keep a copy somewhere other than this phone.`;
    }
  } catch (e) { $('bkMsg').textContent = 'Backup failed: ' + e.message; }
}
$('bkSave').addEventListener('click', () => doBackup(false));
$('bkShare').addEventListener('click', () => doBackup(true));
if (!CAN_SHARE) $('bkShare').style.display = 'none';

$('bkFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try {
    const b = JSON.parse(await f.text());
    if (b.app !== 'gps-watch') throw new Error('this is not a GPS FAIL backup file');
    const nf = Array.isArray(b.fields) ? b.fields.length : 0, nt = Array.isArray(b.tracks) ? b.tracks.length : 0;
    if (!confirm(`Restore settings, ${nf} airfields and ${nt} tracks from this backup?\nSettings and the airfield list on this device will be replaced; tracks are added.`)) return;
    if (b.cfg) { cfg = Object.assign({}, DEFAULTS, b.cfg); saveCfg(); }
    if (Array.isArray(b.fields)) { FIELDS = b.fields; saveFields(); }
    if (b.freqs && typeof b.freqs === 'object') { FREQS = b.freqs; saveFreqs(); }
    if (b.datasets && typeof b.datasets === 'object') { DATASETS = b.datasets; saveDatasets(); }
    let added = 0;
    for (const t of (b.tracks || [])) {
      if (await getTrack(t.meta.id)) continue;
      await putTrack(t.meta, t.pts); added++;
    }
    $('bkMsg').textContent = `Restored. ${added} track${added === 1 ? '' : 's'} added. Reloading…`;
    setTimeout(() => location.reload(), 1200);
  } catch (err) { $('bkMsg').textContent = 'Restore failed: ' + err.message; }
});

// ---------- tracks saved by v1/v2 in localStorage ----------
async function migrateLegacy() {
  try {
    const s = localStorage.getItem('gpswatch.track');
    if (!s) return;
    const arr = JSON.parse(s);
    const pts = Array.isArray(arr) ? arr.filter(p => p && p[1] != null).map(pack) : [];
    if (pts.length > 1) {
      let dist = 0, maxAlt = null;
      for (let i = 1; i < pts.length; i++) {
        const r = distBrg(pts[i - 1][1], pts[i - 1][2], pts[i][1], pts[i][2]);
        if (r.nm < 3 && (pts[i][5] == null || pts[i][5] > 1.5)) dist += r.nm;
        if (pts[i][3] != null && (maxAlt == null || pts[i][3] > maxAlt)) maxAlt = pts[i][3];
      }
      await putTrack({ id: pts[0][0], name: defaultName(pts[0], pts[pts.length - 1]), start: pts[0][0], end: pts[pts.length - 1][0],
        n: pts.length, dist, maxAlt, live: false }, pts);
    }
    localStorage.removeItem('gpswatch.track');
  } catch (e) {}
}

// ---------- phone battery (where the browser reports it) ----------
function battWarn(p) {
  log('Phone battery ' + p + '%');
  if (S.running) {
    if (cfg.sound) playPattern(1);
    if (cfg.speech) speak('Phone battery ' + p + ' percent', cfg.sound ? 1000 : 0);
  }
}
if (navigator.getBattery) {
  navigator.getBattery().then(b => {
    const chip = $('bat');
    chip.style.display = '';
    let w20 = false, w10 = false;
    const upd = () => {
      const pct = Math.round(b.level * 100);
      chip.textContent = (b.charging ? 'charging ' : 'battery ') + pct + '%';
      if (b.charging) { w20 = w10 = false; return; }
      if (pct <= 10 && !w10) { w10 = w20 = true; battWarn(pct); }
      else if (pct <= 20 && !w20) { w20 = true; battWarn(pct); }
    };
    b.addEventListener('levelchange', upd);
    b.addEventListener('chargingchange', upd);
    upd();
  }).catch(() => {});
}

migrateLegacy().then(() => { renderTracks(); refreshStorage(); });
