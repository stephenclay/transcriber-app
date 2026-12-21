// Small Web Audio synth for playing transcribed notes: a few simple instrument voices.
export const VOICES = {
  piano: 'Piano', epiano: 'Electric piano', sine: 'Sine',
};

export function scheduleNotes(ctx, dest, notes, { voice = 'piano', from = 0, when = ctx.currentTime } = {}) {
  const nodes = [];
  for (const n of notes) {
    if (n.end <= from) continue;
    const t0 = when + Math.max(n.start - from, 0);
    const late = Math.max(from - n.start, 0);
    const dur = Math.max(n.end - n.start - late, 0.03);
    nodes.push(...playNote(ctx, dest, n.pitch, (n.velocity || 80) / 127, t0, dur, voice, late));
  }
  return () => { for (const s of nodes) { try { s.stop(); } catch (e) {} } };
}

function playNote(ctx, dest, pitch, vel, t0, dur, voice, late) {
  const f = 440 * Math.pow(2, (pitch - 69) / 12);
  const out = ctx.createGain();
  out.connect(dest);
  const peak = 0.18 * vel * vel + 0.03;
  const rel = 0.25, end = t0 + dur;
  const srcs = [];
  if (voice === 'sine') {
    const o = ctx.createOscillator(); o.frequency.value = f; o.connect(out); srcs.push(o);
    out.gain.setValueAtTime(0, t0);
    out.gain.linearRampToValueAtTime(peak, t0 + 0.01);
    out.gain.setValueAtTime(peak, end);
    out.gain.exponentialRampToValueAtTime(0.0001, end + 0.15);
  } else {
    // decaying partials; brighter and faster-decaying in the high register
    const parts = voice === 'piano' ? [[1, 1], [2, 0.45], [3, 0.22], [4, 0.12], [5, 0.06]] : [[1, 1], [2, 0.12], [3.0, 0.05], [14, 0.04]];
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass';
    lp.frequency.value = Math.min(18000, f * (voice === 'piano' ? 6 + 10 * vel : 8));
    lp.connect(out);
    const decay = voice === 'piano' ? Math.max(0.6, 5 - (pitch - 40) * 0.06) : 2.2;
    for (const [h, a] of parts) {
      const o = ctx.createOscillator(); o.type = 'sine';
      o.frequency.value = f * h * (voice === 'piano' ? Math.sqrt(1 + 0.0003 * h * h) : 1);
      const g = ctx.createGain(); g.gain.value = a;
      o.connect(g); g.connect(lp); srcs.push(o);
    }
    const lvl = peak * Math.exp(-late / decay);
    out.gain.setValueAtTime(0, t0);
    out.gain.linearRampToValueAtTime(lvl, t0 + 0.004);
    out.gain.setTargetAtTime(0, t0 + 0.004, decay / 3);
    out.gain.setTargetAtTime(0, end, rel / 4);
  }
  for (const o of srcs) { o.start(t0); o.stop(end + 0.6); }
  return srcs;
}
