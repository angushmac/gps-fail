'use strict';
// v5.7a: views (set-up / flight / post-flight / chooser), menu, simulation gating, heading reference,
// Android takeoff-elevation correction and the pre-flight check. Loaded last.
S.simAllowed = false;
const VIEW = { cur: 'setup', stage: 'rose', epi: false, prevRun: false, chooserOpen: false };
try { if (localStorage.getItem('gpswatch.stage') === 'map') VIEW.stage = 'map'; } catch (e) {}

// ---------- views ----------
function setView(v) {
  VIEW.cur = v;
  document.body.classList.remove('v-setup', 'v-fly', 'v-post');
  document.body.classList.add('v-' + v);
  if (v !== 'fly') closeChooser();
  closeMenu();
  window.scrollTo(0, 0);
  if (v === 'fly') { applyStage(); setTimeout(() => { renderGuide(Date.now()); navRender(); }, 50); }
}
function applyStage() {
  const st = $('stage'), map = VIEW.stage === 'map';
  st.classList.toggle('mapMain', map); st.classList.toggle('roseMain', !map);
  NAV.thumbBR = map; GD.thumbIsMap = !map;
  try { localStorage.setItem('gpswatch.stage', VIEW.stage); } catch (e) {}
}
function swapStage() {
  VIEW.stage = VIEW.stage === 'map' ? 'rose' : 'map'; applyStage();
  setTimeout(() => { renderGuide(Date.now()); navRender(); }, 0);
}
['paneRose', 'paneMap'].forEach(id => $(id).addEventListener('click', e => {
  const thumb = id === 'paneRose' ? VIEW.stage === 'map' : VIEW.stage === 'rose';
  if (thumb) { e.stopPropagation(); e.preventDefault(); swapStage(); }
}, true));

// ---------- chooser (view e) ----------
function openChooser() {
  if (!S.running) return;
  const sb = $('status').getBoundingClientRect().bottom;
  document.documentElement.style.setProperty('--sbh', Math.max(0, Math.round(sb)) + 'px');
  VIEW.chooserOpen = true; document.body.classList.add('chooser');
  closeMenu(); chooserRefresh(); navRender();
}
function closeChooser() { VIEW.chooserOpen = false; document.body.classList.remove('chooser'); }
function onTargetSet() { chooserRefresh(); }
function chooserRefresh() {
  const bad = S.running && S.level >= 2;
  $('chWarn').style.display = bad ? 'block' : 'none';
  $('chTitle').textContent = GD.target ? 'Confirm or change destination' : (bad ? 'Choose a diversion airfield' : 'Choose a destination');
  $('gCancel').style.display = GD.target ? '' : 'none';
  $('chDone').textContent = GD.target ? 'Keep ' + (GD.target.id || GD.target.n) + ' and close' : 'Close';
}
$('chDone').addEventListener('click', closeChooser);
$('chRadio').addEventListener('click', () => { openOv(); });
$('gCancel').addEventListener('click', () => setTimeout(chooserRefresh, 0));
['btnCallJump', 'btnDivert', 'destBar', 'mnDivert'].forEach(id => $(id).addEventListener('click', e => { if (e.target.id === 'gComp') return; openChooser(); }));
$('gComp').addEventListener('click', e => e.stopPropagation());

// ---------- radio drawer ----------
function openRadioDrawer() { $('radioBar').classList.add('open'); $('radioArrow').textContent = '▴'; $('callDet').open = true; }
$('radioToggle').addEventListener('click', () => {
  const o = $('radioBar').classList.toggle('open'); $('radioArrow').textContent = o ? '▴' : '▾'; $('callDet').open = true;
});
$('callDet').open = true;
$('callDet').addEventListener('toggle', () => { $('callDet').open = true; });

// ---------- menu ----------
function openMenu() { menuSync(); $('menu').style.display = 'block'; }
function closeMenu() { $('menu').style.display = 'none'; }
function menuSync() {
  $('mnSimOn').style.display = S.simAllowed ? '' : 'none';
  $('mnSimOff').style.display = S.simAllowed ? 'none' : '';
}
$('btnMenu').addEventListener('click', openMenu);
$('mnClose').addEventListener('click', closeMenu);
$('mnSwap').addEventListener('click', () => { closeMenu(); swapStage(); });
$('btnSim').addEventListener('click', closeMenu);
$('testBar').addEventListener('click', () => { if (S.sim) $('btnSim').click(); });
$('mnAllow').addEventListener('click', () => {
  if (!confirm('Restart monitoring with simulated failures allowed? Your destination and speed setting are kept; the flight is saved as two tracks.')) return;
  const keep = { t: GD.target, u: GD.userTas };
  stop(); S.simAllowed = true; setSimUi(); start();
  GD.target = keep.t; GD.userTas = keep.u; saveTarget();
  VIEW.prevRun = true; S.drNotes.push('Monitoring restarted to allow simulated failures'); log('Restarted with simulated failures allowed');
  setView('fly'); closeMenu();
});
$('btnStop').addEventListener('click', () => {});   // confirm and stop are handled in app.js

// ---------- set-up options ----------
function setSimUi() {
  $('simOn').classList.toggle('on', S.simAllowed); $('simOff').classList.toggle('on', !S.simAllowed);
}
$('simOn').addEventListener('click', () => { if (!S.running) { S.simAllowed = true; setSimUi(); } });
$('simOff').addEventListener('click', () => { if (!S.running) { S.simAllowed = false; setSimUi(); } });
function refUi() {
  const ok = hasVar();
  if (cfg.hdgRef === 'M' && !ok) { cfg.hdgRef = 'T'; saveCfg(); }
  $('refM').disabled = !ok; $('refT').classList.toggle('on', cfg.hdgRef !== 'M'); $('refM').classList.toggle('on', cfg.hdgRef === 'M');
  $('refNote').textContent = ok ? '' : 'Magnetic is unavailable until the variation is entered above.';
}
$('refT').addEventListener('click', () => { cfg.hdgRef = 'T'; saveCfg(); refUi(); });
$('refM').addEventListener('click', () => { if (hasVar()) { cfg.hdgRef = 'M'; saveCfg(); refUi(); } });
document.querySelector('[data-k="magVar"]').addEventListener('input', () => setTimeout(refUi, 0));
document.querySelector('[data-k="magVar"]').addEventListener('change', () => setTimeout(refUi, 0));
$('bigStart').addEventListener('click', () => { refUi(); $('btnStart').click(); });
$('btnTracksOpen').addEventListener('click', () => { $('postSum').textContent = 'Saved tracks are listed below.'; setView('post'); });
$('btnNew').addEventListener('click', () => setView('setup'));

// ---------- Android-only takeoff elevation ----------
const IS_ANDROID = /Android/i.test(navigator.userAgent);
if (IS_ANDROID) $('stAltSet').style.display = 'inline-block';
$('stAltSet').addEventListener('click', () => {
  const l = S.last; if (!l || l.alt == null) { showMsg('No GPS altitude yet.'); return; }
  const v = prompt('Known elevation of this spot in feet (blank clears the correction):', '');
  if (v === null) return;
  const e = parseFloat(v);
  cfg.altOff = isFinite(e) ? e - l.alt * FT : 0; saveCfg(); renderGuide(Date.now());
});

// ---------- post-flight summary ----------
function postSummary() {
  const mins = S.startedAt ? (Date.now() - S.startedAt) / 60000 : 0;
  const sim = S.simAllowed ? 'allowed' : 'not allowed';
  $('postSum').innerHTML = `Duration ${Math.round(mins)} min · ${S.fixes} fixes · ${S.errors} errors<br>` +
    `Fastest ground speed ${Math.round(S.maxGs || 0)} kt · Simulated failures ${sim}<br>` +
    (S.drNotes && S.drNotes.length ? esc(S.drNotes.slice(-3).join(' · ')) + '<br>' : '') +
    `<span class="note">The track is saved below. Download plain, or compare DR with GPS.</span>`;
}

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
  add(hasVar(), 'Magnetic variation', hasVar() ? `${cfg.magVar > 0 ? '+' : ''}${cfg.magVar}° (E +)` : 'not set: headings will be TRUE only', 'optCard');
  const dflt = cfg.cruiseTas === DEFAULTS.cruiseTas;
  add(!dflt, 'Cruise IAS', dflt ? `still the default (${Math.round(cfg.cruiseTas)} kt): set yours` : `${Math.round(cfg.cruiseTas)} kt`, 'detAc');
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
  if (S.running || VIEW.cur !== 'setup') return;
  const L = preItems();
  const html = L.map((x, i) => `<li class="${x.ok === true ? 'ok' : 'warn'}" data-i="${i}"><b>${x.ok === true ? '✓' : x.ok === false ? '!' : '?'}</b><div>${esc(x.label)}<br><span>${esc(x.detail)}</span></div></li>`).join('');
  if (html !== preSig) { $('preList').innerHTML = html; preSig = html; $('preList')._items = L; }
}
$('preList').addEventListener('click', e => {
  const li = e.target.closest('li'); if (!li) return;
  const it = ($('preList')._items || [])[+li.dataset.i]; if (!it || !it.open) return;
  if (it.open === 'compass') { startCompass(); setTimeout(preRender, 800); return; }
  const d = $(it.open); if (d) { if (d.tagName === 'DETAILS') d.open = true; d.scrollIntoView({ behavior: 'smooth', block: 'start' }); }
});

// ---------- nearest suggestion (shown in the chooser when there is no destination) ----------
function suggTick() {
  const b = $('sugg'), now = Date.now();
  if (!(S.running && VIEW.chooserOpen && !GD.target && FIELDS.length)) { b.style.display = 'none'; return; }
  const ref = refPosition(now); if (!ref) { b.style.display = 'none'; return; }
  const rows = nearestFields(ref, cfg.divRadius, 8).filter(r => r.f.cat !== 'private' && r.f.cat !== 'heli');
  if (!rows.length) { b.style.display = 'none'; return; }
  const r = rows[0], f = r.f;
  b.dataset.key = f.lat + ',' + f.lon;
  b.textContent = `Nearest: tap to go to ${f.id || f.n} ${f.id ? f.n : ''} · ${r.nm.toFixed(0)} nm${frsLine(f)}`;
  b.style.display = 'block';
}
$('sugg').addEventListener('click', () => {
  const f = FIELDS.find(x => (x.lat + ',' + x.lon) === $('sugg').dataset.key);
  if (f) setTarget(f);
});

// ---------- 1 s tick ----------
function viewTick() {
  const run = !!S.running;
  if (run && !VIEW.prevRun) {
    S.drNotes.push('Simulated failures ' + (S.simAllowed ? 'allowed' : 'not allowed') + ' for this flight');
    VIEW.epi = false; setView('fly');
  } else if (!run && VIEW.prevRun) { postSummary(); setView('post'); }
  VIEW.prevRun = run;
  if (run) {
    if (S.level >= 2 && !VIEW.epi) { VIEW.epi = true; openChooser(); }
    if (S.level < 2) VIEW.epi = false;
    $('testBar').style.display = S.sim ? 'block' : 'none';
    $('radioToggle').classList.toggle('fld', S.level < 2);
    $('radioFreq').textContent = $('fbVal').textContent;
    if (VIEW.chooserOpen) chooserRefresh();
  } else $('testBar').style.display = 'none';
  menuSync(); suggTick();
  if (run) document.documentElement.style.setProperty('--sbh', Math.round($('status').getBoundingClientRect().bottom) + 'px');
}
setInterval(viewTick, 1000);
setInterval(preRender, 2000);
setSimUi(); refUi(); applyStage(); preRender();
