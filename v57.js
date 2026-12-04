'use strict';
// v5.7: pre-flight / in-flight modes, pre-flight checklist, one-tap "go to nearest" suggestion.
// Loaded last. Uses: S, cfg, DEFAULTS, FIELDS, DATASETS, dsStatus, GD, hasVar, startCompass, setTarget, nearestFields, refPosition, frsLine, LEVELS, $

// ---------- modes ----------
function modeTick() {
  const fly = !!S.running;
  document.body.classList.toggle('flying', fly);
  if (!fly) document.body.classList.remove('showSetup');
  $('btnSetup').textContent = document.body.classList.contains('showSetup') ? 'Hide set-up' : 'Set-up';
}
$('btnSetup').addEventListener('click', () => { document.body.classList.toggle('showSetup'); modeTick(); });

// ---------- pre-flight check ----------
const PRE = { perm: null, persisted: null };
try {
  if (navigator.permissions && navigator.permissions.query) {
    navigator.permissions.query({ name: 'geolocation' }).then(p => { PRE.perm = p.state; p.onchange = () => { PRE.perm = p.state; }; }).catch(() => {});
  }
  if (navigator.storage && navigator.storage.persisted) navigator.storage.persisted().then(v => { PRE.persisted = v; }).catch(() => {});
} catch (e) {}

function preItems() {
  const L = [], add = (ok, label, detail, open) => L.push({ ok, label, detail, open });
  const standalone = (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  add(PRE.perm === 'granted' ? true : PRE.perm === 'denied' ? false : null, 'Location permission',
    PRE.perm === 'granted' ? 'allowed' : PRE.perm === 'denied' ? 'BLOCKED: allow location for this app in phone settings' : 'will be asked when you press Start (choose Precise, While Using)', '');
  add(GD.comp.h != null, 'Compass', GD.comp.h != null ? `reading ${Math.round(GD.comp.h)}°` : 'not yet enabled: tap here, then keep the phone flat', 'compass');
  add(hasVar(), 'Magnetic variation', hasVar() ? `${cfg.magVar > 0 ? '+' : ''}${cfg.magVar}° (E +)` : 'not set: headings will show as TRUE', 'detAlert');
  const dflt = cfg.cruiseTas === DEFAULTS.cruiseTas && cfg.climbTas === DEFAULTS.climbTas && cfg.descTas === DEFAULTS.descTas;
  add(!dflt, 'Aircraft speeds', dflt ? `still the default values (cruise ${Math.round(cfg.cruiseTas)} kt IAS): set yours` : `cruise ${Math.round(cfg.cruiseTas)} kt IAS`, 'detAc');
  add(!!cfg.callsign, 'Callsign', cfg.callsign ? cfg.callsign : 'not set (used in the radio call)', 'detAc');
  const nf = FIELDS.length, withF = FIELDS.filter(f => (f.frs && f.frs.length) || ff(f)).length;
  add(nf > 0, 'Airfields', nf ? `${nf} stored, ${withF} with a frequency` : 'none loaded: import a file', 'detFld');
  Object.keys(DATASETS).forEach(n => { const st = dsStatus(DATASETS[n]); add(!st.warn, 'Dataset ' + n, st.txt, 'detFld'); });
  add(standalone, 'Installed to Home Screen', standalone ? 'yes' : 'no: Safari may delete stored data after about 7 days unused, and the screen may sleep', '');
  add(PRE.persisted === true ? true : PRE.persisted === false ? false : null, 'Data protected from clean-up', PRE.persisted === true ? 'yes' : 'not confirmed: ask in Data, storage & backup', 'detData');
  let lb = 0; try { lb = +localStorage.getItem('gpswatch.lastBackup') || 0; } catch (e) {}
  const days = lb ? (Date.now() - lb) / 86400000 : null;
  add(lb ? days < 30 : false, 'Backup', lb ? `${Math.round(days)} day${Math.round(days) === 1 ? '' : 's'} ago` : 'never made', 'detData');
  return L;
}
let preSig = '';
function preRender() {
  if (S.running) return;
  const L = preItems();
  const html = L.map((x, i) => `<li class="${x.ok === true ? 'ok' : 'warn'}" data-i="${i}"><b>${x.ok === true ? '✓' : x.ok === false ? '!' : '?'}</b><div>${esc(x.label)}<br><span>${esc(x.detail)}</span></div></li>`).join('');
  if (html !== preSig) { $('preList').innerHTML = html; preSig = html; $('preList')._items = L; }
}
$('preList').addEventListener('click', e => {
  const li = e.target.closest('li'); if (!li) return;
  const it = ($('preList')._items || [])[+li.dataset.i]; if (!it || !it.open) return;
  if (it.open === 'compass') { startCompass(); setTimeout(preRender, 800); return; }
  const d = $(it.open); if (d) { d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
});

// ---------- one-tap suggestion when GPS is poor or lost ----------
function suggTick() {
  const b = $('sugg'), now = Date.now();
  if (!(S.running && S.level >= 2 && !GD.target && FIELDS.length)) { b.style.display = 'none'; return; }
  const ref = refPosition(now); if (!ref) { b.style.display = 'none'; return; }
  const rows = nearestFields(ref, cfg.divRadius, 8).filter(r => r.f.cat !== 'private' && r.f.cat !== 'heli');
  if (!rows.length) { b.style.display = 'none'; return; }
  const r = rows[0], f = r.f;
  b.dataset.key = f.lat + ',' + f.lon;
  b.textContent = `${LEVELS[S.level]}: tap to go to ${f.id || f.n} ${f.id ? f.n : ''} · ${r.nm.toFixed(0)} nm${frsLine(f)}`;
  b.style.display = 'block';
}
$('sugg').addEventListener('click', () => {
  const f = FIELDS.find(x => (x.lat + ',' + x.lon) === $('sugg').dataset.key);
  if (f) setTarget(f);
});

setInterval(() => { modeTick(); suggTick(); }, 1000);
setInterval(preRender, 2000);
modeTick(); preRender();
