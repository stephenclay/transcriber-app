// Turns Basic Pitch's raw model output (per-frame note and onset likelihoods for 88 keys)
// into notes. Ported from Spotify's outputToNotesPoly (Apache 2.0), with every setting
// exposed and an extra pass that joins a held note that was split into repeats.
const N = 88, MIDI_OFFSET = 21, SR = 22050, HOP = 256;
const FPS = Math.floor(SR / HOP);                  // 86 frames per second
const ANNOT_N_FRAMES = FPS * 2, AUDIO_N_SAMPLES = SR * 2 - HOP;
const WINDOW_OFFSET = (HOP / SR) * (ANNOT_N_FRAMES - AUDIO_N_SAMPLES / HOP) + 0.0018;
const frameToTime = f => (f * HOP) / SR - WINDOW_OFFSET * Math.floor(f / ANNOT_N_FRAMES);
export const BP_FPS = FPS;

export const BP_DEFAULTS = {
  onsetThresh: 0.5,      // how sure the model must be that a key was struck
  frameThresh: 0.3,      // how sure it must be that a note is still sounding
  minNoteMs: 128,        // shortest note kept
  toleranceMs: 128,      // how long a note may dip below the sounding threshold before it ends
  inferOnsets: true,     // also start notes where a pitch suddenly gets louder
  leftovers: true,       // turn leftover sounding energy into extra notes (no key press needed)
  joinMs: 0,             // join a same-pitch restart within this gap unless it was clearly re-struck
  minPitch: 21, maxPitch: 108,
};

// frames, onsets: Float32Array(nFrames * 88)
export function bpNotes(frames, onsets, nFrames, opt = {}) {
  const o = { ...BP_DEFAULTS, ...opt };
  const minLen = Math.round(o.minNoteMs / 1000 * FPS);
  const tol = Math.max(1, Math.round(o.toleranceMs / 1000 * FPS));
  const fT = o.frameThresh;
  const lo = Math.max(0, o.minPitch - MIDI_OFFSET), hi = Math.min(N - 1, o.maxPitch - MIDI_OFFSET);
  const at = (a, t, k) => a[t * N + k];

  // onsets, optionally boosted by sudden rises in the sounding likelihood
  let on = onsets;
  if (o.inferOnsets) {
    on = new Float32Array(onsets.length);
    const diff = new Float32Array(onsets.length);
    let onMax = 0, dMax = 0;
    for (let i = 0; i < onsets.length; i++) onMax = Math.max(onMax, onsets[i]);
    for (let t = 2; t < nFrames; t++) for (let k = 0; k < N; k++) {
      const d1 = at(frames, t, k) - at(frames, t - 1, k), d2 = at(frames, t, k) - at(frames, t - 2, k);
      const d = Math.max(Math.min(d1, d2), 0); diff[t * N + k] = d; if (d > dMax) dMax = d;
    }
    for (let i = 0; i < on.length; i++) on[i] = Math.max(onsets[i], dMax > 0 ? onMax * diff[i] / dMax : 0);
  }
  // local peaks above the onset threshold, latest first (as in the original)
  const starts = [];
  for (let t = 0; t < nFrames; t++) for (let k = lo; k <= hi; k++) {
    const v = at(on, t, k);
    if (v <= o.onsetThresh) continue;
    if (t > 0 && !(v > at(on, t - 1, k))) continue;
    if (t < nFrames - 1 && !(v > at(on, t + 1, k))) continue;
    starts.push([t, k]);
  }
  starts.sort((a, b) => b[0] - a[0] || b[1] - a[1]);

  const rem = frames.slice();
  for (let t = 0; t < nFrames; t++) for (let k = 0; k < N; k++) if (k < lo || k > hi) rem[t * N + k] = 0;
  const notes = [];
  const clear = (t, k) => { rem[t * N + k] = 0; if (k < N - 1) rem[t * N + k + 1] = 0; if (k > 0) rem[t * N + k - 1] = 0; };
  const amp = (k, a, b) => { let s = 0; for (let t = a; t < b; t++) s += at(frames, t, k); return s / Math.max(1, b - a); };

  for (const [t0, k] of starts) {
    if (t0 >= nFrames - 1) continue;
    let i = t0 + 1, c = 0;
    while (i < nFrames - 1 && c < tol) { c = rem[i * N + k] < fT ? c + 1 : 0; i++; }
    i -= c;
    if (i - t0 <= minLen) continue;
    for (let j = t0; j < i; j++) clear(j, k);
    notes.push({ s: t0, e: i, k, a: amp(k, t0, i), struck: true });
  }

  if (o.leftovers) {
    for (;;) {
      let best = fT, bt = -1, bk = -1;
      for (let i = 0; i < rem.length; i++) if (rem[i] > best) { best = rem[i]; bt = (i / N) | 0; bk = i % N; }
      if (bt < 0) break;
      rem[bt * N + bk] = 0;
      let i = bt + 1, c = 0;
      while (i < nFrames - 1 && c < tol) { c = rem[i * N + bk] < fT ? c + 1 : 0; clear(i, bk); i++; }
      const e = i - 1 - c;
      i = bt - 1; c = 0;
      while (i > 0 && c < tol) { c = rem[i * N + bk] < fT ? c + 1 : 0; clear(i, bk); i--; }
      const s = i + 1 + c;
      if (e - s <= minLen) continue;
      notes.push({ s, e, k: bk, a: amp(bk, s, e), struck: false });
    }
  }

  // join same-pitch notes split by a short gap, unless the second one was clearly struck again
  if (o.joinMs > 0) {
    const gap = Math.round(o.joinMs / 1000 * FPS);
    const struckAgain = (t, k) => { let m = 0; for (let j = Math.max(0, t - 2); j <= Math.min(nFrames - 1, t + 2); j++) m = Math.max(m, at(onsets, j, k)); return m >= o.onsetThresh; };
    const byKey = new Map();
    for (const n of notes) { if (!byKey.has(n.k)) byKey.set(n.k, []); byKey.get(n.k).push(n); }
    notes.length = 0;
    for (const list of byKey.values()) {
      list.sort((a, b) => a.s - b.s);
      let cur = list[0];
      for (let i = 1; i < list.length; i++) {
        const n = list[i];
        if (n.s - cur.e <= gap && !struckAgain(n.s, n.k)) {
          const len1 = cur.e - cur.s, len2 = n.e - n.s;
          cur.a = (cur.a * len1 + n.a * len2) / Math.max(1, len1 + len2);
          cur.e = Math.max(cur.e, n.e);
        } else { notes.push(cur); cur = n; }
      }
      notes.push(cur);
    }
  }

  return notes.map(n => ({
    start: frameToTime(n.s), end: frameToTime(n.e), pitch: n.k + MIDI_OFFSET,
    velocity: Math.max(1, Math.min(127, Math.round(n.a * 127))),
  })).sort((a, b) => a.start - b.start || a.pitch - b.pitch);
}
