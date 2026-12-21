import * as db from './store.js';
import { startRecording } from './recorder.js';
import { Roll } from './roll.js';
import { scheduleNotes, VOICES } from './synth.js';
import { makeMidi } from './midi.js';
import { bpNotes, BP_DEFAULTS } from './bpnotes.js';
import { runBasicPitch } from './bp.js';
import { MODEL_FILES, MODEL_BYTES } from './models.js';

const $ = id => document.getElementById(id);
const lines = [];
function log(m) { lines.push(`${new Date().toLocaleTimeString()}  ${m}`); $('log').textContent = lines.slice(-60).join('\n'); }
addEventListener('error', e => log('Error: ' + (e.message || e.error)));
addEventListener('unhandledrejection', e => log('Error: ' + (e.reason && (e.reason.message || e.reason))));

// ================= service worker, offline models, multi-threading =================
async function setupOffline() {
  if (!('serviceWorker' in navigator)) { offlineMsg('This browser cannot keep the app for offline use.'); return; }
  try {
    const reg = await navigator.serviceWorker.register('sw.js');
    if (!navigator.serviceWorker.controller) {
      // first visit: reload once the worker is in charge, so offline files and multi-threading switch on
      await new Promise(r => navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }));
      if (!sessionStorage.getItem('reloaded')) { sessionStorage.setItem('reloaded', '1'); location.reload(); return; }
    }
    navigator.serviceWorker.addEventListener('controllerchange', () => offlineMsg('An update to the app is ready. Close the app and open it again to use it.'));
    reg.update().catch(() => {});
  } catch (e) { log('Offline setup failed: ' + e.message); }
  log(`Multi-threading ${self.crossOriginIsolated ? 'available' : 'not available'}.`);
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) {}
  checkModels(true);
}
async function missingModels() {
  try {
    const c = await caches.open('models-v1'), miss = [];
    for (const f of MODEL_FILES) if (!(await c.match(new URL(f, location.href).href, { ignoreSearch: true }))) miss.push(f);
    return miss;
  } catch (e) { return MODEL_FILES.slice(); }
}
function offlineMsg(html, button) {
  const el = $('offline'); el.textContent = '';
  const p = document.createElement('div'); p.textContent = html; el.append(p);
  if (button) el.append(button);
}
let downloading = false;
async function checkModels(auto) {
  const miss = await missingModels();
  if (!miss.length) { offlineMsg('Both transcription models are on this phone. The app works offline.'); return true; }
  const b = document.createElement('button'); b.className = 'btn'; b.textContent = 'Download models now';
  b.onclick = () => downloadModels();
  offlineMsg(`The transcription models (about ${Math.round(MODEL_BYTES / 1e6)} MB) aren't fully on this phone yet. They download once, then the app works offline.`, b);
  if (auto && navigator.onLine && navigator.serviceWorker.controller) downloadModels();
  return false;
}
async function downloadModels() {
  if (downloading) return; downloading = true;
  const miss = await missingModels();
  let got = 0;
  const bar = document.createElement('div'); bar.className = 'prog'; const i = document.createElement('i'); bar.append(i);
  offlineMsg('Downloading models for offline use…'); $('offline').append(bar);
  try {
    for (const f of miss) {
      const r = await fetch(f); if (!r.ok) throw new Error(`${f}: HTTP ${r.status}`);
      const rd = r.body.getReader();
      for (;;) { const { done, value } = await rd.read(); if (done) break; got += value.length;
        i.style.width = Math.min(100, got / MODEL_BYTES * 100).toFixed(1) + '%';
        $('offline').firstChild.textContent = `Downloading models for offline use… ${(got / 1e6).toFixed(0)} MB`; }
    }
    await new Promise(r => setTimeout(r, 300));
  } catch (e) { log('Model download stopped: ' + e.message); }
  downloading = false;
  checkModels(false);
}

// ================= audio =================
let ctx = null, gRec = null, gNotes = null;
function audio() {
  if (ctx && ctx.state === 'closed') ctx = null;
  if (!ctx) {
    try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch (e) {}
    ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
    gRec = ctx.createGain(); gNotes = ctx.createGain(); gRec.connect(ctx.destination); gNotes.connect(ctx.destination);
    const b = ctx.createBuffer(1, 128, ctx.sampleRate), s = ctx.createBufferSource(); s.buffer = b; s.connect(ctx.destination); s.start();
    applyMix();
  }
  if (ctx.state !== 'running') ctx.resume().catch(e => log('Audio resume failed: ' + e));
  return ctx;
}
function setSessionForPlayback() { try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {} }
async function resample(data, from, to) {
  if (from === to) return data;
  const off = new OfflineAudioContext(1, Math.ceil(data.length / from * to), to);
  const b = off.createBuffer(1, data.length, from); b.getChannelData(0).set(data);
  const s = off.createBufferSource(); s.buffer = b; s.connect(off.destination); s.start();
  return (await off.startRendering()).getChannelData(0).slice();
}
async function decodeFile(ab) {
  const off = new OfflineAudioContext(1, 44100, 44100);
  const buf = await new Promise((res, rej) => { const p = off.decodeAudioData(ab, res, rej); if (p && p.catch) p.catch(rej); });
  const mono = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels; }
  return resample(mono, buf.sampleRate, 44100);
}
function envelope(a44) {
  const n = Math.ceil(a44.length / 441), env = new Float32Array(n); let pk = 1e-6;
  for (let i = 0; i < n; i++) { let m = 0; for (let k = i * 441, e = Math.min(k + 441, a44.length); k < e; k++) { const v = Math.abs(a44[k]); if (v > m) m = v; } env[i] = m; if (m > pk) pk = m; }
  for (let i = 0; i < n; i++) env[i] /= pk;
  return env;
}

// ================= home: record, import, list =================
let lastSet = 'tk'; // the model chosen most recently, preselected for new takes
let rec = null;
const fmtDur = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
$('recBtn').onclick = async () => {
  if (rec) return stopRec();
  const c = audio();
  try {
    rec = await startRecording(c, (pk, secs) => { $('meter').style.width = Math.min(100, pk * 140) + '%'; $('recState').textContent = 'Recording ' + fmtDur(secs); });
    document.body.classList.add('recording'); $('recState').textContent = 'Recording 0:00';
    wake(true);
  } catch (e) { rec = null; $('recState').textContent = 'Microphone not available'; log('Microphone: ' + (e.name || '') + ' ' + e.message); }
};
async function stopRec() {
  const r = rec; rec = null; document.body.classList.remove('recording'); wake(false);
  const data = r.stop(); $('meter').style.width = '0'; $('recState').textContent = 'Saving…';
  setSessionForPlayback();
  if (data.length < r.rate * 0.3) { $('recState').textContent = 'Too short, not saved'; return; }
  const a44 = await resample(data, r.rate, 44100);
  const take = await newTake(a44, 'Take ' + new Date().toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }));
  $('recState').textContent = 'Ready to record';
  await openTake(take.id);
}
async function newTake(a44, name) {
  const bpm = clampBpm(+$('bpmNext').value);
  const take = { id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()), name, created: Date.now(), dur: a44.length / 44100, bpm, notes: { tk: null, bp: null }, active: lastSet, bpOpts: { ...BP_DEFAULTS } };
  await db.putAudio(take.id, a44); await db.putTake(take);
  return take;
}
$('importFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { const a44 = await decodeFile(await f.arrayBuffer()); const t = await newTake(a44, f.name.replace(/\.[^.]+$/, '')); await openTake(t.id); }
  catch (err) { alertBox('Could not read that file: ' + err.message); }
};
const clampBpm = v => Math.max(30, Math.min(300, Math.round(v) || 120));
document.querySelectorAll('[data-bpm]').forEach(b => b.onclick = () => { $('bpmNext').value = clampBpm(+$('bpmNext').value + +b.dataset.bpm); db.setSetting('bpm', +$('bpmNext').value); });
$('bpmNext').onchange = () => { $('bpmNext').value = clampBpm(+$('bpmNext').value); db.setSetting('bpm', +$('bpmNext').value); };

async function renderTakes() {
  const takes = await db.listTakes(), ul = $('takes'); ul.textContent = '';
  $('noTakes').hidden = takes.length > 0;
  for (const t of takes) {
    const li = document.createElement('li');
    const open = document.createElement('button'); open.className = 'open';
    const b = document.createElement('b'); b.textContent = t.name;
    const s = document.createElement('span');
    const n = t.notes && t.notes[t.active]; 
    s.textContent = `${fmtDur(t.dur)} · ${t.bpm} BPM · ${n ? n.length + ' notes' : 'not transcribed'}`;
    open.append(b, s); open.onclick = () => openTake(t.id);
    const del = document.createElement('button'); del.className = 'del'; del.textContent = '✕'; del.setAttribute('aria-label', 'Delete ' + t.name);
    del.onclick = async () => { if (await confirmBox(`Delete “${t.name}”? This can't be undone.`)) { await db.deleteTake(t.id); renderTakes(); } };
    li.append(open, del); ul.append(li);
  }
}

// ================= editor =================
const E = { take: null, a44: null, env: null, undo: [], redo: [], bpRaw: null, playing: false, pos: 0, startedAt: 0, startPos: 0, src: null, stopSynth: null };
const probe = document.createElement('i'); probe.style.display = 'none'; document.body.append(probe);
const cssColor = v => { probe.style.color = `var(${v})`; return getComputedStyle(probe).color; };
const roll = new Roll($('roll'), {
  onChange: (notes, before) => { if (before) pushUndo(before); E.take.notes[E.take.active] = notes; save(); if (E.playing) restartSynth(); },
  onSeek: t => seek(t),
  onAudition: (p, v) => audition(p, v),
  onSelect: n => { $('delBtn').disabled = !n; $('selInfo').textContent = n ? `${noteName(n.pitch)} · starts ${n.start.toFixed(2)} s · ${(n.end - n.start).toFixed(2)} s long · velocity ${n.velocity}` : '\u00a0'; },
});
function themeRoll() { roll.colors = { a: cssColor('--acc'), b: cssColor('--b'), ink: cssColor('--ink'), line: cssColor('--line'), bg: cssColor('--roll') }; roll.draw(); }
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', themeRoll);
const noteName = p => ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'][p % 12] + (Math.floor(p / 12) - 1);
for (const [k, v] of Object.entries(VOICES)) $('voice').add(new Option(v, k));

async function openTake(id) {
  stop();
  const take = await db.getTake(id); if (!take) return;
  E.take = take; E.a44 = await db.getAudio(id); E.env = envelope(E.a44); E.undo = []; E.redo = []; E.bpRaw = null; E.pos = 0;
  $('home').hidden = true; $('editor').hidden = false; scrollTo(0, 0);
  $('takeName').value = take.name; $('bpm').value = take.bpm;
  themeRoll();
  roll.setTake({ notes: take.notes[take.active] || [], other: otherNotes(), dur: take.dur, env: E.env, bpm: take.bpm });
  setActive(take.active, true); updateUndo(); buildBpControls();
  $('runText').textContent = ''; $('runBar').style.width = '0';
  location.hash = 'take';
}
function otherNotes() { return $('overlay').checked ? E.take.notes[E.take.active === 'tk' ? 'bp' : 'tk'] : null; }
function setActive(set, quiet) {
  E.take.active = set;
  document.querySelectorAll('[data-set]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.set === set)));
  $('bpPanel').hidden = set !== 'bp';
  roll.setNotes(E.take.notes[set] || [], otherNotes());
  const name = set === 'tk' ? 'Transkun' : 'Basic Pitch';
  $('runBtn').textContent = (E.take.notes[set] ? 'Transcribe again with ' : 'Transcribe with ') + name;
  if (!quiet) { save(); lastSet = set; db.setSetting('lastSet', set); }
  if (E.playing) restartSynth();
}
document.querySelectorAll('[data-set]').forEach(b => b.onclick = () => setActive(b.dataset.set));
$('overlay').onchange = () => roll.setNotes(E.take.notes[E.take.active] || [], otherNotes());
let saveT = 0;
function save() { clearTimeout(saveT); saveT = setTimeout(() => db.putTake(E.take).catch(e => log('Save failed: ' + e.message)), 400); }
$('takeName').onchange = () => { E.take.name = $('takeName').value.trim() || 'Untitled'; save(); };
$('bpm').onchange = () => { E.take.bpm = clampBpm(+$('bpm').value); $('bpm').value = E.take.bpm; roll.bpm = E.take.bpm; roll.draw(); save(); };
$('backBtn').onclick = () => { history.length > 1 && location.hash === '#take' ? history.back() : showHome(); };
addEventListener('hashchange', () => { if (location.hash !== '#take') showHome(); });
function showHome() { stop(); if (E.take) db.putTake(E.take); $('editor').hidden = true; $('home').hidden = false; renderTakes(); }

// ----- undo -----
function pushUndo(before) { E.undo.push({ set: E.take.active, notes: before }); if (E.undo.length > 100) E.undo.shift(); E.redo = []; updateUndo(); }
function updateUndo() { $('undoBtn').disabled = !E.undo.length; $('redoBtn').disabled = !E.redo.length; }
function applyHistory(from, to) {
  const h = from.pop(); if (!h) return;
  to.push({ set: h.set, notes: (E.take.notes[h.set] || []).map(n => ({ ...n })) });
  E.take.notes[h.set] = h.notes; if (E.take.active !== h.set) setActive(h.set, true);
  roll.sel = -1; roll.cb.onSelect(null);
  roll.setNotes(h.notes, otherNotes()); save(); updateUndo(); if (E.playing) restartSynth();
}
$('undoBtn').onclick = () => applyHistory(E.undo, E.redo);
$('redoBtn').onclick = () => applyHistory(E.redo, E.undo);
$('delBtn').onclick = () => roll.deleteSelected();
document.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => { roll.tool = b.dataset.tool; document.querySelectorAll('[data-tool]').forEach(x => x.setAttribute('aria-checked', String(x === b))); });
document.querySelector('[data-tool=select]').setAttribute('aria-checked', 'true');
$('snap').onchange = () => { roll.snapDiv = +$('snap').value; db.setSetting('snap', roll.snapDiv); roll.draw(); };
$('zIn').onclick = () => roll.zoom(1.5); $('zOut').onclick = () => roll.zoom(1 / 1.5);

// ----- transcription -----
let worker = null, busy = false, wl = null;
async function wake(on) { try { if (on && navigator.wakeLock) wl = await navigator.wakeLock.request('screen'); else if (!on && wl) { wl.release(); wl = null; } } catch (e) {} }
function runUI(text, p) { $('runText').textContent = text; if (p != null) $('runBar').style.width = (p * 100).toFixed(1) + '%'; }
$('runBtn').onclick = () => transcribe();
async function transcribe() {
  if (busy || !E.take) return; busy = true; $('runBtn').disabled = true;
  const take = E.take, set = take.active; wake(true);
  try {
    if (set === 'tk') {
      runUI('Starting Transkun…', 0);
      const { notes, secs } = await runTranskun(E.a44, p => runUI(`Transkun: ${(p * 100).toFixed(0)}%`, p));
      setNotesFromModel(take, 'tk', notes);
      runUI(`Transkun: ${notes.length} notes in ${secs.toFixed(0)} s.`, 1);
      log(`Transkun: ${notes.length} notes, ${secs.toFixed(1)} s for ${take.dur.toFixed(1)} s of audio.`);
    } else {
      runUI('Starting Basic Pitch…', 0);
      const t0 = performance.now();
      const a22 = await resample(E.a44, 44100, 22050);
      const raw = await runBasicPitch(a22, p => runUI(`Basic Pitch: ${(p * 100).toFixed(0)}%`, p));
      await db.putBpRaw(take.id, raw); if (E.take === take) E.bpRaw = raw;
      const notes = bpNotes(raw.frames, raw.onsets, raw.nFrames, take.bpOpts);
      const secs = (performance.now() - t0) / 1000;
      setNotesFromModel(take, 'bp', notes);
      runUI(`Basic Pitch: ${notes.length} notes in ${secs.toFixed(0)} s.`, 1);
      log(`Basic Pitch (${raw.backend}): ${notes.length} notes, ${secs.toFixed(1)} s.`);
    }
  } catch (e) { runUI('Transcription failed: ' + e.message); log('Transcription failed: ' + e.message); }
  busy = false; $('runBtn').disabled = false; wake(false);
}
function setNotesFromModel(take, set, notes) {
  if (E.take === take && take.notes[set]) pushUndo(take.notes[set]);
  take.notes[set] = notes;
  if (E.take === take) { setActive(take.active, true); roll.setNotes(take.notes[take.active] || [], otherNotes()); }
  db.putTake(take);
}
function runTranskun(a44, onProgress) {
  return new Promise((res, rej) => {
    if (!worker) {
      worker = new Worker(new URL('./tk-worker.js', import.meta.url), { type: 'module' });
      worker.onerror = e => { log('Transkun worker error: ' + (e.message || 'failed to start')); };
    }
    const prev = localStorage.getItem('tk-running'); if (prev) log(`Last Transkun run didn't finish (${prev}); the page may have run out of memory.`);
    localStorage.setItem('tk-running', 'starting');
    worker.onmessage = e => {
      const m = e.data;
      if (m.type === 'info') log(`Transkun using ${m.threads} thread${m.threads > 1 ? 's' : ''}${m.note ? ' (' + m.note + ')' : ''}.`);
      if (m.type === 'progress') { localStorage.setItem('tk-running', `${(m.p * 100).toFixed(0)}%`); onProgress(m.p); }
      if (m.type === 'done') { localStorage.removeItem('tk-running'); res(m); }
      if (m.type === 'error') { localStorage.removeItem('tk-running'); rej(new Error(m.message)); }
    };
    worker.postMessage({ type: 'run', audio: a44.slice() });
  });
}

// ----- Basic Pitch settings -----
const BP_CTL = [
  ['onsetThresh', 'Key-press sensitivity', 0.1, 0.9, 0.05, v => v.toFixed(2), 'Higher needs a clearer attack to start a note.'],
  ['frameThresh', 'Hold sensitivity', 0.05, 0.6, 0.01, v => v.toFixed(2), 'Lower keeps fading notes going longer.'],
  ['toleranceMs', 'Dip allowed before a note ends', 30, 1000, 10, v => v + ' ms'],
  ['joinMs', 'Join repeats within', 0, 1500, 10, v => v ? v + ' ms' : 'Off', 'Joins a same-pitch restart that had no new key press.'],
  ['minNoteMs', 'Shortest note', 20, 400, 5, v => v + ' ms'],
];
function buildBpControls() {
  const box = $('bpCtl'); box.textContent = '';
  const o = E.take.bpOpts = { ...BP_DEFAULTS, ...(E.take.bpOpts || {}) };
  for (const [k, label, min, max, step, fmt, hint] of BP_CTL) {
    const l = document.createElement('label'); const sp = document.createElement('span'); sp.textContent = label;
    const out = document.createElement('output'); out.textContent = fmt(o[k]);
    const r = document.createElement('input'); Object.assign(r, { type: 'range', min, max, step, value: o[k] }); r.setAttribute('aria-label', label);
    r.oninput = () => { o[k] = +r.value; out.textContent = fmt(o[k]); rebuildBp(); };
    l.append(sp, out, r);
    if (hint) { const h = document.createElement('span'); h.className = 'mute'; h.style.gridColumn = '1/-1'; h.textContent = hint; l.append(h); }
    box.append(l);
  }
  for (const [k, label] of [['inferOnsets', 'Start notes where a pitch suddenly gets louder'], ['leftovers', 'Make notes from leftover sound (can add repeats)']]) {
    const l = document.createElement('label'); l.className = 'chk';
    const c = document.createElement('input'); c.type = 'checkbox'; c.checked = o[k];
    c.onchange = () => { o[k] = c.checked; rebuildBp(); };
    l.append(c, document.createTextNode(label)); box.append(l);
  }
}
let bpT = 0, bpBefore = null;
async function rebuildBp() {
  save();
  if (!E.bpRaw) E.bpRaw = await db.getBpRaw(E.take.id);
  if (!E.bpRaw) { runUI('Run Basic Pitch once, then these settings apply instantly.'); return; }
  if (!bpBefore && E.take.notes.bp) bpBefore = E.take.notes.bp;
  clearTimeout(bpT);
  bpT = setTimeout(() => {
    const r = E.bpRaw, notes = bpNotes(r.frames, r.onsets, r.nFrames, E.take.bpOpts);
    if (bpBefore) { pushUndo(bpBefore); bpBefore = null; }
    E.take.notes.bp = notes; setActive('bp', true); save();
    runUI(`Basic Pitch: ${notes.length} notes with these settings.`);
  }, 120);
}
$('bpReset').onclick = () => { E.take.bpOpts = { ...BP_DEFAULTS }; buildBpControls(); rebuildBp(); };

// ----- playback -----
function applyMix() { if (!ctx) return; const m = $('mix').value / 100; gRec.gain.setTargetAtTime(Math.cos(m * Math.PI / 2), ctx.currentTime, 0.02); gNotes.gain.setTargetAtTime(Math.sin(m * Math.PI / 2), ctx.currentTime, 0.02); }
$('mix').oninput = applyMix;
const curPos = () => E.playing ? E.startPos + ctx.currentTime - E.startedAt : E.pos;
function restartSynth(from = curPos(), when = ctx.currentTime + 0.03) {
  if (E.stopSynth) E.stopSynth();
  E.stopSynth = scheduleNotes(ctx, gNotes, E.take.notes[E.take.active] || [], { voice: $('voice').value, from, when });
}
function play() {
  setSessionForPlayback();
  const c = audio();
  if (E.pos >= E.take.dur - 0.05) E.pos = 0;
  const when = c.currentTime + 0.06;
  const b = c.createBuffer(1, E.a44.length, 44100); b.getChannelData(0).set(E.a44);
  const src = c.createBufferSource(); src.buffer = b; src.connect(gRec); src.start(when, E.pos);
  E.src = src; E.startedAt = when; E.startPos = E.pos; E.playing = true;
  restartSynth(E.pos, when);
  $('playBtn').textContent = 'Stop';
  requestAnimationFrame(tick);
  setTimeout(() => { if (E.playing && ctx.state !== 'running') log(`Sound is ${ctx.state}; tap Play again.`); }, 800);
}
function stop() {
  if (!E.playing) return;
  E.pos = Math.min(curPos(), E.take.dur);
  try { E.src.stop(); } catch (e) {}
  if (E.stopSynth) E.stopSynth();
  E.playing = false; $('playBtn').textContent = 'Play'; roll.setPos(E.pos, false); clock();
}
function tick() {
  if (!E.playing) return;
  const p = curPos();
  if (p >= E.take.dur + 0.4) { stop(); E.pos = 0; roll.setPos(0, false); clock(); return; }
  roll.setPos(Math.max(0, p), true); clock();
  requestAnimationFrame(tick);
}
function clock() { const p = Math.max(0, curPos()); $('clock').textContent = `${Math.floor(p / 60)}:${(p % 60).toFixed(1).padStart(4, '0')}`; }
function seek(t) { const was = E.playing; stop(); E.pos = t; roll.setPos(t, false); clock(); if (was) play(); }
$('playBtn').onclick = () => E.playing ? stop() : play();
$('homeBtn').onclick = () => seek(0);
$('voice').onchange = () => { db.setSetting('voice', $('voice').value); if (E.playing) restartSynth(); };
function audition(p, v = 90) { const c = audio(); setSessionForPlayback(); scheduleNotes(c, c.destination, [{ start: 0, end: 0.35, pitch: p, velocity: v }], { voice: $('voice').value, from: 0, when: c.currentTime + 0.01 }); }

// ----- MIDI export -----
$('exportBtn').onclick = async () => {
  const notes = E.take.notes[E.take.active];
  if (!notes || !notes.length) { alertBox('There are no notes to export yet. Transcribe the take first.'); return; }
  const data = makeMidi(notes, { bpm: E.take.bpm, name: E.take.name });
  const fname = (E.take.name.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'take') + '.mid';
  const file = new File([data], fname, { type: 'audio/midi' });
  try {
    if (navigator.canShare && navigator.canShare({ files: [file] })) { await navigator.share({ files: [file], title: fname }); return; }
  } catch (e) { if (e.name === 'AbortError') return; log('Share failed: ' + e.message); }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = fname; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
};

// ----- dialogs -----
function confirmBox(text) {
  return new Promise(res => {
    $('dlgText').textContent = text; $('dlg').hidden = false; $('dlgYes').hidden = false; $('dlgNo').textContent = 'Cancel';
    $('dlgYes').onclick = () => { $('dlg').hidden = true; res(true); };
    $('dlgNo').onclick = () => { $('dlg').hidden = true; res(false); };
  });
}
function alertBox(text) { $('dlgText').textContent = text; $('dlg').hidden = false; $('dlgYes').hidden = true; $('dlgNo').textContent = 'OK'; $('dlgNo').onclick = () => { $('dlg').hidden = true; }; }

// ================= start =================
(async () => {
  $('bpmNext').value = await db.getSetting('bpm', 120);
  lastSet = await db.getSetting('lastSet', 'tk');
  $('voice').value = await db.getSetting('voice', 'piano');
  roll.snapDiv = await db.getSetting('snap', 0); $('snap').value = roll.snapDiv;
  if (location.hash === '#take') history.replaceState(null, '', location.pathname);
  renderTakes();
  setupOffline();
})();
