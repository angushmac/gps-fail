'use strict';
// v5.7d: (v5.7a views) + data update, A-Z list, two-group frequencies. Views (set-up / flight / post-flight / chooser), menu, simulation gating, heading reference,
// Android takeoff-elevation correction and the pre-flight check. Loaded last.
S.simAllowed = false;
const VIEW = { cur: 'setup', stage: 'rose', epi: false, prevRun: false, chooserOpen: false };
try { if (localStorage.getItem('gpswatch.stage') === 'map') VIEW.stage = 'map'; } catch (e) {}

// ---------- views ----------
function setView(v) {
  VIEW.cur = v;
  document.body.classList.remove('v-setup', 'v-fly', 'v-post');
  document.body.classList.add('v-' + v);
  if (v !== 'fly') { closeChooser(); closeCheck(); }
  closeMenu();
  if (v === 'setup') { $('stTrkBox').appendChild($('trkCard')); $('trkCard').open = false; try { renderTracks(); } catch (e) {} }
  else if (v === 'post') { $('vPost').insertBefore($('trkCard'), $('btnNew').parentNode); $('trkCard').open = true; }
  window.scrollTo(0, 0);
  if (v === 'fly') { document.documentElement.style.setProperty('--sbh', Math.round($('status').getBoundingClientRect().bottom) + 'px'); applyStage(); setTimeout(() => { renderGuide(Date.now()); navRender(); }, 50); }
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
  if (VIEW.chooserOpen) return;           // in the chooser the map is full size: taps select airfields
  const thumb = id === 'paneRose' ? VIEW.stage === 'map' : VIEW.stage === 'rose';
  if (thumb) { e.stopPropagation(); e.preventDefault(); swapStage(); }
}, true));

// ---------- chooser (view e) ----------
function openChooser() {
  if (!S.running) return;
  const sb = $('status').getBoundingClientRect().bottom;
  document.documentElement.style.setProperty('--sbh', Math.max(0, Math.round(sb)) + 'px');
  VIEW.chooserOpen = true; document.body.classList.add('chooser');
  $('chMapBox').appendChild($('paneMap'));           // the map comes first in this view
  NAV.thumbBR = false; NAV.chooseR = null; NAV.R0 = null; VIEW.fitPending = true; VIEW.pick = null; NAV.pickF = null; pickRefresh();
  closeMenu(); chooserRefresh(); fitChooserMap(); navRender();
}
function closeChooser() {
  const was = VIEW.chooserOpen;
  VIEW.chooserOpen = false; document.body.classList.remove('chooser');
  if (was || $('paneMap').parentNode !== $('stage')) { $('stage').appendChild($('paneMap')); NAV.chooseR = null; NAV.pickF = null; VIEW.pick = null; pickRefresh(); applyStage(); }
}
// smallest zoom that shows at least 3 candidate airfields (the existing destination is always drawn, with an edge arrow if outside)
function fitChooserMap() {
  const ref = S.running ? refPosition(Date.now()) : null; if (!ref) return;
  VIEW.fitPending = false;
  const c = nearestFields(ref, 150, 60), need = c.length >= 3 ? c[2].nm * 1.15 : 150;
  NAV.chooseR = MAP_STEPS.find(x => x >= need) || MAP_STEPS[MAP_STEPS.length - 1]; NAV.R0 = NAV.chooseR;
  navRender();
}
// a tap (map, list or A-Z) only highlights; the destination changes when "Go to this airfield" is pressed
function pickFromMap(f) {
  if (!S.running) return;
  if (!VIEW.chooserOpen) openChooser();
  VIEW.pick = f; NAV.pickF = f; pickRefresh(); navRender();
}
function pickRefresh() {
  const f = VIEW.pick, box = $('chPick');
  box.classList.toggle('on', !!f); document.body.classList.toggle('picking', !!f); if (!f) return;
  const ref = refPosition(Date.now()), same = GD.target && GD.target.lat === f.lat && GD.target.lon === f.lon;
  let line = '';
  if (ref) {
    const r = distBrg(ref.lat, ref.lon, f.lat, f.lon), st = steer(r.brg, tasNow(), NAV.wind), hd = st ? st.hdg : r.brg;
    line = `${r.nm.toFixed(1)} nm · heading ${p3(toMagIf(hd))}°${unitCh()}` + (st && st.gs > 5 ? ` · ~${Math.round(r.nm / st.gs * 60)} min` : '');
  }
  $('chPickTx').innerHTML = `<b>${esc(afFull(f))}</b>${same ? ' <span style="color:#7CFC9A">(current destination)</span>' : ''}<br>${line}${f.e != null && f.e !== '' ? ' · elev ' + esc(f.e) + ' ft' : ''}${f.ppr ? ' · PPR' : ''}${esc(frsLine(f))}${trustTag(f) ? ' · ' + esc(trustTag(f)) : ''}`;
  $('chPickGo').textContent = same ? 'Keep this destination' : 'Go to this airfield';
}
$('chPickGo').addEventListener('click', () => {
  const f = VIEW.pick; if (!f) return;
  const same = GD.target && GD.target.lat === f.lat && GD.target.lon === f.lon;
  VIEW.pick = null; NAV.pickF = null;
  if (!same) setTarget(f);
  pickRefresh(); navRender();
});
$('chPickAgain').addEventListener('click', () => { VIEW.pick = null; NAV.pickF = null; pickRefresh(); navRender(); try { $('vChoose').scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { $('vChoose').scrollTop = 0; } });
$('chPickNo').addEventListener('click', () => { VIEW.pick = null; NAV.pickF = null; pickRefresh(); navRender(); closeChooser(); });   // leave the chooser; the destination stays as it was
function onTargetSet() { chooserRefresh(); allRender(); }
function chooserRefresh() {
  const bad = S.running && S.level >= 2;
  $('chHint').textContent = bad ? 'Confirm your original destination, or pick a diversion. Use Radio if you need to call.' :
    GD.target ? 'Keep this destination, or choose another. For a local flight, choose your home base.' :
    'Where are you heading? For a local flight, choose your home base. You can change it later from the destination bar.';
  const hm = cfg.home; $('homeGo').style.display = hm ? '' : 'none';
  if (hm) $('homeGo').textContent = '★ Home base: ' + afFull(hm);
  $('chAll').checked = !!cfg.showAll; $('chHome').style.display = GD.target ? '' : 'none';
  $('chWarn').style.display = bad ? 'block' : 'none';
  $('chTitle').textContent = GD.target ? 'Confirm or change destination' : (bad ? 'Choose a diversion airfield' : 'Choose a destination');
  $('gCancel').style.display = GD.target ? '' : 'none';
  $('chDone').textContent = GD.target ? 'Keep ' + afShort(GD.target) + ' and close' : (bad ? 'Close' : 'No destination: just monitor');
}
$('chDone').addEventListener('click', closeChooser);
$('chAll').addEventListener('change', () => { cfg.showAll = $('chAll').checked; saveCfg(); navRender(); });
$('homeGo').addEventListener('click', () => { if (cfg.home) setTarget(cfg.home); });
$('chHome').addEventListener('click', () => {
  const t = GD.target; if (!t) return;
  cfg.home = { id: t.id, n: t.n, lat: t.lat, lon: t.lon, e: t.e, fr: t.fr, frs: t.frs, cat: t.cat }; saveCfg(); chooserRefresh(); showMsg('Home base set to ' + afShort(t));
});

// ---------- GPS failure check (first screen of view e): flat compass, speed, wind, then on to the chooser ----------
VIEW.chk = { a: null, spd: null, wind: null, d: null };
function openCheck() {
  if (!S.running) return;
  document.documentElement.style.setProperty('--sbh', Math.max(0, Math.round($('status').getBoundingClientRect().bottom)) + 'px');
  VIEW.chk = { a: null, spd: null, wind: null, d: null }; document.body.classList.add('check'); checkRefresh();
}
function closeCheck() { document.body.classList.remove('check'); }
function checkRefresh() {
  if (!document.body.classList.contains('check')) return;
  const now = Date.now(), c = GD.comp, fresh = c.h != null && now - c.at < 2500, autoA = fresh && c.flat, okA = VIEW.chk.a != null ? VIEW.chk.a : autoA;
  $('ckA').classList.toggle('done', okA); $('ckAm').textContent = okA ? '✓' : '○';
  $('ckAt').textContent = c.h == null ? 'No compass reading yet. Enable the compass; iPhones ask permission.' :
    !fresh ? 'No recent compass data.' : !c.flat ? 'Not flat: lay the phone level, top edge towards the nose.' :
    `Flat and steady. Reading ${p3(c.h)}°M${c.acc != null && c.acc >= 0 ? ' (±' + Math.round(c.acc) + '°)' : ''}. Keep it exactly forward.`;
  $('ckAcomp').style.display = c.h == null ? '' : 'none';
  const gs = GD.shownGs != null ? GD.shownGs : 0, spdSet = !!userSpd(), okB = VIEW.chk.spd != null ? VIEW.chk.spd : spdSet;
  $('ckSpd').innerHTML = `${Math.round(gs)}&nbsp;kt<br><small style="font-size:15px;color:var(--dim);white-space:nowrap">${mphOf(gs)}&nbsp;mph</small>`;
  $('ckBt').textContent = GD.shownGs == null ? 'No speed calculated yet. Set it with −5 / +5, or use your cruise IAS.' : $('gGsNote').textContent ? 'Source: ' + $('gGsNote').textContent + '. Adjust it if you are flying a different speed.' : 'Adjust it if you are flying a different speed.';
  $('ckB').classList.toggle('done', okB); $('ckBm').textContent = okB ? '✓' : '○';
  const w = NAV.wind, okC = VIEW.chk.wind != null ? VIEW.chk.wind : false;
  $('ckW').textContent = w ? `From ${p3(w.from)}°T, ${ktm(w.spd)}` : (NAV.windLock ? 'Calm assumed' : 'No wind estimate: calm assumed');
  $('ckCt').textContent = w ? `${w.conf} confidence, worked out ${ageStr((now - w.at) / 1000)} ago. A wrong wind moves the position estimate, so check it against what you know.` : '';
  $('ckC').classList.toggle('done', okC); $('ckCm').textContent = okC ? '✓' : '○';
  const okD = VIEW.chk.d === true;
  $('ckD').classList.toggle('done', okD); $('ckDm').textContent = okD ? '✓' : '○';
  $('ckNext').disabled = !okD; $('ckNext').textContent = okD ? 'Next: confirm destination or choose a diversion ▸' : 'Tick box 4 to continue';
  VIEW.shown = { a: okA, spd: okB, wind: okC, d: okD };
}
// tap a box (or its heading) to tick or un-tick it; a manual choice stays until the check is opened again
[['ckA', 'a'], ['ckB', 'spd'], ['ckC', 'wind'], ['ckD', 'd']].forEach(([id, k]) => $(id).querySelector('.ct').addEventListener('click', () => { VIEW.chk[k] = !(VIEW.shown && VIEW.shown[k]); checkRefresh(); }));
$('ckAcomp').addEventListener('click', () => { $('gComp').click(); setTimeout(checkRefresh, 600); });
$('ckCruise').addEventListener('click', () => { setUserSpd(cfg.cruiseTas); checkRefresh(); });
$('ckUp').addEventListener('click', () => { spdStep(1); checkRefresh(); });
$('ckDn').addEventListener('click', () => { spdStep(-1); checkRefresh(); });
$('ckBok').addEventListener('click', () => { VIEW.chk.spd = true; if ($('drConfirm').style.display !== 'none') $('drConfirm').click(); checkRefresh(); });
$('ckDok').addEventListener('click', () => { VIEW.chk.d = true; checkRefresh(); });
$('ckCok').addEventListener('click', () => { VIEW.chk.wind = true; checkRefresh(); });
$('ckCcalm').addEventListener('click', () => { NAV.wind = null; NAV.windLock = true; VIEW.chk.wind = true; navRender(); renderGuide(Date.now()); checkRefresh(); });
$('ckNext').addEventListener('click', () => { closeCheck(); openChooser(); });
$('chRadio').addEventListener('click', () => { openOv(); });
$('gCancel').addEventListener('click', () => setTimeout(chooserRefresh, 0));
['btnCallJump', 'btnDivert', 'destBar', 'mnDivert'].forEach(id => $(id).addEventListener('click', e => { if (e.target.id === 'gComp') return; openChooser(); }));
$('gComp').addEventListener('click', e => e.stopPropagation());

// ---------- add an airfield during the flight ----------
function cFill(force) {
  const ref = S.running ? refPosition(Date.now()) : null;
  if (!ref) { $('adMsg').textContent = 'No position yet: type the latitude and longitude.'; return; }
  if (!force && $('adLat').value.trim()) return;
  $('adLat').value = ref.lat.toFixed(5); $('adLon').value = ref.lon.toFixed(5);
  if (!ref.est && S.last && S.last.alt != null) $('adElev').value = Math.round(S.last.alt * FT);
  $('adMsg').textContent = ref.est ? 'Filled in the ESTIMATED position (dead reckoning), which may be several miles out. Check it, or type the real position.' : 'Filled in your GPS position. GPS altitude can be 50 ft or more out, so check the elevation.';
}
function cAddNow(go) {
  const r = buildField($('adName').value, $('adId').value, $('adLat').value, $('adLon').value, $('adElev').value, $('adFreq').value);
  if (r.err) { $('adMsg').textContent = r.err; return; }
  FIELDS.push(r.f); const ok = saveFields();
  ['adName', 'adId', 'adLat', 'adLon', 'adElev', 'adFreq'].forEach(i => { $(i).value = ''; });
  $('adMsg').textContent = 'Added ' + r.f.n + (ok ? '.' : ', but this browser would not store it.');
  if (go) setTarget(r.f);
  navRender(); chooserRefresh(); allRender(); fitChooserMap();
}
$('adUse').addEventListener('click', () => cFill(true));
$('adAdd').addEventListener('click', () => cAddNow(false));
$('adAddGo').addEventListener('click', () => cAddNow(true));
$('addDet').addEventListener('toggle', () => { if ($('addDet').open) cFill(false); });
$('mnAdd').addEventListener('click', () => { closeMenu(); openChooser(); $('addDet').open = true; cFill(false); setTimeout(() => $('addDet').scrollIntoView({ block: 'start' }), 60); });

// ---------- radio drawer ----------
function setRadioOpen(o) { $('radioBar').classList.toggle('open', o); document.body.classList.toggle('radioOpen', o); $('radioArrow').textContent = o ? '▴' : '▾'; if (o) { $('callDet').open = true; $('radioBody').scrollTop = 0; } }
function openRadioDrawer() { setRadioOpen(true); }
$('radioToggle').addEventListener('click', () => setRadioOpen(!$('radioBar').classList.contains('open')));
$('radioClose').addEventListener('click', () => setRadioOpen(false));
$('radioClose2').addEventListener('click', () => setRadioOpen(false));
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
  VIEW.prevRun = true; closeChooser(); S.drNotes.push('Monitoring restarted to allow simulated failures'); log('Restarted with simulated failures allowed');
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
function openTracks() {
  const fl = !!S.running;
  $('postSum').textContent = fl ? 'The flight is still running: monitoring and recording carry on while you look at saved tracks.' : 'Saved tracks are listed below.';
  $('btnNew').textContent = fl ? '◂ Back to flight' : '◂ Back to set-up';
  setView('post'); try { renderTracks(); } catch (e) {}
}
$('btnTracksOpen').addEventListener('click', openTracks);
$('mnTracks').addEventListener('click', () => { closeMenu(); openTracks(); });
$('btnNew').addEventListener('click', () => { if (S.running) setView('fly'); else setView('setup'); });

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
    `Fastest ground speed ${ktm(S.maxGs || 0)} · Simulated failures ${sim}<br>` +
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
  add(!dflt, 'Cruise IAS', dflt ? `still the default (${ktm(cfg.cruiseTas)}): set yours` : ktm(cfg.cruiseTas), 'detAc');
  add(!!cfg.callsign, 'Callsign', cfg.callsign ? cfg.callsign : 'not set (used in the radio call)', 'detAc');
  const au = Object.keys(DATASETS).filter(n => /^Auto /.test(n)).map(n => DATASETS[n].imported || 0), last = au.length ? Math.max(...au) : 0, ad = last ? (Date.now() - last) / 86400000 : null;
  add(last ? ad < 28 : false, 'Airfield data update', last ? `${Math.round(ad)} day${Math.round(ad) === 1 ? '' : 's'} ago` : 'never updated: press Update airfield data when you have a connection', 'updCard');
  const nf = FIELDS.length, withF = FIELDS.filter(f => (f.frs && f.frs.length) || ff(f)).length;
  add(nf > 0, 'Airfields', nf ? `${nf} stored, ${withF} with a frequency` : 'none loaded: press Update airfield data (needs a data connection)', nf ? 'detFld' : 'updCard');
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
  b.textContent = `Nearest: tap to go to ${afName(f)} · ${r.nm.toFixed(0)} nm${frsLine(f)}`;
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
    VIEW.epi = false; setView('fly'); openChooser();   // encourage a destination (or home base) at the start
  } else if (!run && VIEW.prevRun) { postSummary(); $('btnNew').textContent = '◂ Back to set-up'; setView('post'); }
  VIEW.prevRun = run;
  if (run) {
    if (S.level >= 2 && !VIEW.epi) { VIEW.epi = true; openCheck(); }
    document.body.classList.toggle('gpsfail', S.level >= 2);
    checkRefresh();
    if (VIEW.chooserOpen && VIEW.fitPending) fitChooserMap();
    if (S.level < 2) VIEW.epi = false;
    $('testBar').style.display = S.sim ? 'block' : 'none';
    $('radioToggle').classList.toggle('fail', S.level >= 2);
    $('radioFreq').textContent = $('fbVal').textContent;
    if (VIEW.chooserOpen) chooserRefresh();
  } else { $('testBar').style.display = 'none'; document.body.classList.remove('gpsfail'); }
  menuSync(); suggTick();
  if (run) document.documentElement.style.setProperty('--sbh', Math.round($('status').getBoundingClientRect().bottom) + 'px');
}
// ---------- airfield data update (UK, France), merged over what is stored ----------
const DATA_URL_DEFAULT = 'https://angushmac.github.io/gps-fail-data-refresher/data/index.json', UPD_HOME = 200, UPD_EXTRA = 100, UPD_MAXC = 3;   // radius (nm) around the start and destination, and around each extra centre (up to 3)
const dataUrl = () => { try { return localStorage.getItem('gpswatch.dataUrl') || DATA_URL_DEFAULT; } catch (e) { return DATA_URL_DEFAULT; } };
$('updUrl').value = dataUrl();
$('updUrl').addEventListener('change', () => { try { const v = $('updUrl').value.trim(); if (v) localStorage.setItem('gpswatch.dataUrl', v); else { localStorage.removeItem('gpswatch.dataUrl'); $('updUrl').value = DATA_URL_DEFAULT; } } catch (e) {} });
function updStatus() {
  const k = Object.keys(DATASETS).filter(n => /^Auto /.test(n));
  $('updStatus').textContent = k.length ? k.map(n => { const d = DATASETS[n]; return `${n}: build cycle ${d.airac || '?'}, ${d.count} airfields, updated ${new Date(d.imported).toLocaleDateString()}`; }).join(' · ') + ` · ${FIELDS.length} airfields stored, about ${Math.round(JSON.stringify(FIELDS).length / 1024)} KB` : 'Not updated yet. Press the button below with a data connection.';
}
const aroundKey = 'gpswatch.around';
try { $('updAround').value = localStorage.getItem(aroundKey) || ''; } catch (e) {}
$('updAround').addEventListener('change', () => { try { localStorage.setItem(aroundKey, $('updAround').value.trim()); } catch (e) {} });
function aroundPts() {            // extra centres typed by the pilot: "lat, lon" or the code/name of a stored airfield
  const out = [], bad = [];
  String($('updAround').value || '').split(';').map(x => x.trim()).filter(Boolean).forEach(t => {
    const m = t.split(/[,\s]+(?=[-+\d]|[NSEW]\b)/i);
    if (/\d/.test(t) && m.length >= 2) { const la = parseCoord(m[0], true), lo = parseCoord(m.slice(1).join(' '), false); if (!isNaN(la) && !isNaN(lo)) { out.push({ lat: la, lon: lo, r: UPD_EXTRA }); return; } }
    const q = t.toLowerCase(), f = FIELDS.find(x => String(x.id || '').toLowerCase() === q) || FIELDS.find(x => String(x.n || '').toLowerCase().includes(q));
    if (f) out.push({ lat: f.lat, lon: f.lon, r: UPD_EXTRA }); else bad.push(t);
  });
  const extra = Math.max(0, out.length - UPD_MAXC);
  return { out: out.slice(0, UPD_MAXC), bad, extra };
}
const posNow = () => new Promise(res => {
  if (S.last) return res({ lat: S.last.lat, lon: S.last.lon });
  if (!navigator.geolocation) return res(null);
  navigator.geolocation.getCurrentPosition(p => res({ lat: p.coords.latitude, lon: p.coords.longitude }), () => res(null), { timeout: 8000, maximumAge: 600000 });
});
const inBox = (p, bb) => { const dl = p.r / 60, dn = p.r / 60 / Math.max(0.2, Math.cos(rad(p.lat))); return p.lat >= bb[0] - dl && p.lat <= bb[2] + dl && p.lon >= bb[1] - dn && p.lon <= bb[3] + dn; };
async function updateData() {
  const info = $('updInfo'), btn = $('btnUpdate');
  if (navigator.onLine === false) { info.textContent = 'No data connection: try again when you have wifi or mobile data.'; return; }
  btn.disabled = true; info.textContent = 'Finding your position…';
  try {
    const pts = [], a = await posNow(); if (a) pts.push({ lat: a.lat, lon: a.lon, r: UPD_HOME });
    if (GD.target) pts.push({ lat: GD.target.lat, lon: GD.target.lon, r: UPD_HOME });
    const ar = aroundPts(); ar.out.forEach(p => pts.push(p));
    if (ar.extra) { info.textContent = `Only the first ${UPD_MAXC} extra places are used (${ar.extra} ignored).`; }
    if (ar.bad.length) { info.textContent = 'Not understood: ' + ar.bad.join('; ') + '. Use latitude, longitude (e.g. 50.517, 1.621), or a code or name already stored.'; return; }
    if (!pts.length) { info.textContent = 'No start point or destination yet: allow location, choose a destination, or type a place in the box above.'; return; }
    const idx = await (await fetch(dataUrl(), { cache: 'no-store' })).json();
    if (!idx || idx.schema !== 'gps-fail-index/1' || !Array.isArray(idx.files)) throw new Error('that address is not an airfield index');
    const want = idx.files.filter(f => pts.some(p => inBox(p, f.bbox)));
    if (!want.length) { info.textContent = 'No data covers your start point or destination yet (UK and France only).'; return; }
    const base = dataUrl().replace(/[^\/]*$/, ''), idOf = f => String(f.id || '').toUpperCase();
    snapshotForUndo('before data update');
    let added = 0, updated = 0, kept = 0, bad = 0;
    for (const f of want) {
      info.textContent = 'Downloading ' + f.country + '…';
      const doc = await (await fetch(base + f.file, { cache: 'no-store' })).json();
      const r = parseDatasetJSON(doc); bad += r.bad;
      const near = r.out.filter(x => pts.some(p => distBrg(p.lat, p.lon, x.lat, x.lon).nm <= p.r));
      const byId = new Map(); FIELDS.forEach((x, i) => { if (x.id) byId.set(idOf(x), i); });
      for (const nf of near) {
        const k = idOf(nf);
        if (k && byId.has(k)) { if (FIELDS[byId.get(k)].m) { kept++; continue; } FIELDS[byId.get(k)] = nf; updated++; }
        else { FIELDS.push(nf); if (k) byId.set(k, FIELDS.length - 1); added++; }
      }
      DATASETS[r.meta.name] = { source: r.meta.source, airac: r.meta.airac, from: r.meta.from, to: r.meta.to, count: FIELDS.filter(x => x.ds === r.meta.name).length, imported: Date.now() };
    }
    saveDatasets();
    const ok = saveFields();
    const where = pts.map(p => p.lat.toFixed(2) + ', ' + p.lon.toFixed(2)).join('; ');
    info.textContent = (ok ? (added + updated ? `Done: ${updated} updated, ${added} added, ${kept} of yours left as they were. ${FIELDS.length} airfields are now stored.` : `Downloaded ${want.map(x => x.country).join(' and ')}, but no airfields lie within range of ${where} (200 nm of your start and destination, 100 nm of extra places). ${FIELDS.length} airfields are stored.`) : 'Downloaded, but this browser would not store it all.') + (bad ? ` ${bad} invalid value(s) ignored.` : '') + ' Nothing was deleted.';
    updStatus(); allRender(); navRender(); preSig = ''; preRender();
  } catch (e) { info.textContent = 'Update failed: ' + e.message; }
  finally { btn.disabled = false; }
}
$('btnUpdate').addEventListener('click', updateData);
async function tidyData() {
  const info = $('updInfo'), pts = [], a = await posNow(); if (a) pts.push({ lat: a.lat, lon: a.lon, r: UPD_HOME });
  if (GD.target) pts.push({ lat: GD.target.lat, lon: GD.target.lon, r: UPD_HOME });
  aroundPts().out.forEach(p => pts.push(p));
  if (!pts.length) { info.textContent = 'Need a start point or a destination first.'; return; }
  const far = f => f.ds && !f.m && !pts.some(p => distBrg(p.lat, p.lon, f.lat, f.lon).nm <= p.r);
  const n = FIELDS.filter(far).length;
  if (!n) { info.textContent = 'Nothing to tidy: every downloaded airfield is within range.'; return; }
  if (!confirm(`Remove ${n} downloaded airfields outside 200 nm of your start and destination (and 100 nm of any extra place)? Your own entries are kept. "Undo last import" can bring them back.`)) return;
  snapshotForUndo('before tidy');
  FIELDS = FIELDS.filter(f => !far(f)); saveFields(); updStatus(); allRender(); navRender();
  info.textContent = `Removed ${n} downloaded airfields. ${FIELDS.length} remain.`;
}
$('btnTidy').addEventListener('click', tidyData);
updStatus();

// ---------- all airfields, A-Z with search ----------
const ALL = { n: 100 };   // 100 when browsing A-Z, reset to 8 while searching
function allRender() {
  const q = $('allQ').value.trim().toLowerCase();
  if (!q && !$('allDet').open) { $('allHit').innerHTML = ''; return; }
  const now = Date.now(), ref = S.running ? refPosition(now) : null, tg = GD.target;
  const arr = FIELDS.filter(f => !q || ((f.n || '') + ' ' + (f.id || '')).toLowerCase().includes(q))
    .sort((a, b) => String(a.n || a.id).localeCompare(String(b.n || b.id), 'en', { sensitivity: 'base' }));
  $('allCnt').textContent = `(${FIELDS.length})`;
  const lim = q ? Math.min(ALL.n, 8) : ALL.n, show = arr.slice(0, lim);
  const html = show.map(f => {
    const sel = tg && tg.lat === f.lat && tg.lon === f.lon, d = ref ? distBrg(ref.lat, ref.lon, f.lat, f.lon) : null, tt = trustTag(f);
    return `<div class="dv${sel ? ' sel' : ''}" data-key="${f.lat},${f.lon}"><div class="dl"><div class="dh"><b>${esc(afCode(f))}</b> ${esc(f.n || f.id || '')}</div>` +
      `<div class="dd">${d ? d.nm.toFixed(1) + ' nm · bearing ' + p3(d.brg) + '°T · ' : ''}${f.e != null && f.e !== '' ? 'elev ' + esc(f.e) + ' ft' : ''}${f.ppr ? ' · PPR' : ''}${esc(frsLine(f))}${tt ? ' · ' + esc(tt) : ''}</div></div>` +
      `<div class="gobtn">${sel ? 'Going ✓' : 'Go'}</div></div>`;
  }).join('') || '<div class="note">No airfields match.</div>';
  $('allHit').innerHTML = q ? html : '';
  $('allList').innerHTML = q ? '' : html;
  $('allMore').style.display = arr.length > lim ? '' : 'none';
  $('allMore').textContent = `Show more (${arr.length - lim} left)`;
}
$('allDet').addEventListener('toggle', allRender);
$('allQ').addEventListener('input', () => { ALL.n = 8; allRender(); });
$('allMore').addEventListener('click', () => { ALL.n += $('allQ').value.trim() ? 12 : 150; allRender(); });

setInterval(viewTick, 1000);
setInterval(preRender, 2000);
setSimUi(); refUi(); applyStage(); preRender();

// ---------- portrait only ----------
// Installed (home screen) copies are asked for portrait in the manifest; Android also accepts a lock once the app is running.
// iPhones ignore both, so a landscape phone shows a "turn upright" notice (CSS) instead.
function lockPortrait() { try { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('portrait').catch(() => {}); } catch (e) {} }
lockPortrait(); document.addEventListener('click', lockPortrait, { once: true });

// ---------- chooser: zoom slider, search box that stays in view ----------
$('chZoom').addEventListener('input', () => { NAV.chooseR = zToR(+$('chZoom').value); navRender(); });
const vvp = window.visualViewport;
function kbUpdate() {
  if (!vvp) return;
  const kb = Math.max(0, Math.round(window.innerHeight - vvp.height - vvp.offsetTop));
  document.documentElement.style.setProperty('--kb', (kb > 80 ? kb : 0) + 'px');
}
if (vvp) { vvp.addEventListener('resize', kbUpdate); vvp.addEventListener('scroll', kbUpdate); }
$('allQ').addEventListener('focus', () => {
  document.body.classList.add('typing');
  setTimeout(() => { kbUpdate(); window.scrollTo(0, 0); try { $('srchBox').scrollIntoView({ block: 'start' }); } catch (e) {} }, 350);
});
$('allQ').addEventListener('blur', () => setTimeout(() => { document.body.classList.remove('typing'); kbUpdate(); }, 200));

// ---------- delete tracks older than N days ----------
try { const d = localStorage.getItem('gpswatch.trkDays'); if (d) $('trkDays').value = d; } catch (e) {}
$('trkOld').addEventListener('click', async () => {
  const d = Math.floor(+$('trkDays').value);
  if (!(d >= 1)) { alert('Enter a number of days (1 or more).'); return; }
  try { localStorage.setItem('gpswatch.trkDays', String(d)); } catch (e) {}
  const cut = Date.now() - d * 86400000;
  const old = (await listTracks()).filter(m => m.id !== REC.id && (m.end || m.start) < cut);
  if (!old.length) { alert('No saved tracks are older than ' + d + ' days.'); return; }
  if (!confirm(`Delete ${old.length} track${old.length === 1 ? '' : 's'} older than ${d} days (about ${fmtBytes(old.reduce((s, m) => s + m.n * 55, 0))})? This cannot be undone.`)) return;
  for (const m of old) await deleteTrack(m.id);
  renderTracks(); refreshStorage();
});

// saved tracks sit at the bottom of the set-up screen when the app opens there
if (!document.body.classList.contains('v-post') && !document.body.classList.contains('v-fly')) { $('stTrkBox').appendChild($('trkCard')); $('trkCard').open = false; try { renderTracks(); } catch (e) {} }
