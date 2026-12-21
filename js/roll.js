// Touch-editable piano roll drawn on a canvas.
// Tools: select (tap a note to select, drag to move, drag its ends to resize, drag empty space to scroll),
// draw (tap or drag in empty space to add a note), erase (tap or drag across notes to delete).
// Pinch with two fingers to zoom in time. Tap or drag the ruler to move the playhead.
const KW = 42, RH = 26, NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
const BLACK = [1, 3, 6, 8, 10];

export class Roll {
  constructor(canvas, cb) {
    this.cv = canvas; this.g = canvas.getContext('2d'); this.cb = cb;
    this.notes = []; this.other = null; this.tool = 'select'; this.snapDiv = 0; this.bpm = 120;
    this.dur = 0; this.env = null; this.sel = -1; this.pos = 0; this.playing = false;
    this.t0 = 0; this.pps = 80; this.top = 84; this.rowH = 14;
    this.pointers = new Map(); this.drag = null; this.followHold = 0;
    this.colors = { a: '#ff4f00', b: '#2f80ff', ink: '#111', line: '#ccc', bg: '#f6f6f7' };
    const pe = (n, f) => canvas.addEventListener(n, f, { passive: false });
    pe('pointerdown', e => this.down(e)); pe('pointermove', e => this.move(e));
    pe('pointerup', e => this.up(e)); pe('pointercancel', e => this.up(e));
    canvas.style.touchAction = 'none';
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  // ---- data ----
  setTake({ notes, other, dur, env, bpm }) {
    this.notes = notes || []; this.other = other || null; this.dur = dur; this.env = env; this.bpm = bpm || 120;
    this.sel = -1; this.fit(); this.draw();
  }
  setNotes(notes, other) { this.notes = notes; this.other = other || null; this.sel = Math.min(this.sel, notes.length - 1); this.draw(); }
  fit() {
    const H = this.cv.clientHeight - RH, all = [...this.notes, ...(this.other || [])];
    let lo = 48, hi = 76;
    if (all.length) { lo = Math.min(...all.map(n => n.pitch)) - 2; hi = Math.max(...all.map(n => n.pitch)) + 2; }
    if (hi - lo < 24) { const c = (hi + lo) / 2; lo = Math.round(c - 12); hi = lo + 24; }
    this.rowH = Math.max(11, Math.min(22, H / (hi - lo + 1)));
    this.top = Math.min(108, Math.round((hi + lo) / 2 + H / this.rowH / 2));
    const W = this.cv.clientWidth - KW;
    this.pps = Math.max(25, Math.min(200, W / Math.min(Math.max(this.dur, 4), 10)));
    this.t0 = 0;
  }
  zoom(f) {
    const W = this.cv.clientWidth - KW, mid = this.playing ? this.pos : this.t0 + W / this.pps / 2;
    this.pps = Math.max(8, Math.min(800, this.pps * f));
    this.t0 = Math.max(0, mid - W / this.pps / 2); this.draw();
  }
  get grid() { return this.snapDiv ? 60 / this.bpm * 4 / this.snapDiv : 0; }
  snap(t) { const g = this.grid; return g ? Math.round(t / g) * g : t; }

  // ---- geometry ----
  x(t) { return KW + (t - this.t0) * this.pps; }
  y(p) { return RH + (this.top - p) * this.rowH; }
  tAt(x) { return this.t0 + (x - KW) / this.pps; }
  pitchAt(y) { return Math.max(21, Math.min(108, Math.ceil(this.top - (y - RH) / this.rowH))); }
  hit(px, py) {
    const p = this.pitchAt(py), t = this.tAt(px);
    for (let i = this.notes.length - 1; i >= 0; i--) {
      const n = this.notes[i];
      if (n.pitch !== p) continue;
      const pad = 6 / this.pps;
      if (t >= n.start - pad && t <= n.end + pad) return i;
    }
    return -1;
  }
  local(e) { const r = this.cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  // ---- pointer handling ----
  down(e) {
    e.preventDefault();
    this.cv.setPointerCapture(e.pointerId);
    const [px, py] = this.local(e);
    this.pointers.set(e.pointerId, [px, py]);
    this.followHold = performance.now() + 2500;
    if (this.pointers.size === 2) { // pinch: start fresh
      if (this.drag && this.drag.changed) this.cb.onChange(this.notes);
      const [a, b] = [...this.pointers.values()];
      this.drag = { kind: 'pinch', d0: Math.abs(a[0] - b[0]) || 1, pps0: this.pps, mid: this.tAt((a[0] + b[0]) / 2), midX: (a[0] + b[0]) / 2, top0: this.top, my: (a[1] + b[1]) / 2 };
      return;
    }
    if (this.pointers.size > 2) return;
    const d = { x0: px, y0: py, t: performance.now(), moved: false, changed: false };
    this.drag = d;
    if (py < RH) { d.kind = 'seek'; this.cb.onSeek(Math.max(0, Math.min(this.dur, this.tAt(px)))); return; }
    if (px < KW) { d.kind = 'key'; this.cb.onAudition(this.pitchAt(py)); return; }
    const i = this.hit(px, py);
    if (this.tool === 'erase') { d.kind = 'erase'; if (i >= 0) this.erase(i, d); return; }
    if (i >= 0) {
      const n = this.notes[i], xs = this.x(n.start), xe = this.x(n.end), w = xe - xs;
      this.sel = i; d.i = i; d.orig = { ...n }; d.before = this.snapshot();
      const edge = Math.min(16, Math.max(8, w * 0.3));
      d.kind = px > xe - edge ? 'end' : (w > 36 && px < xs + 10 ? 'start' : 'move');
      if (d.kind === 'move') this.cb.onAudition(n.pitch, n.velocity);
      this.cb.onSelect(n);
      this.draw(); return;
    }
    if (this.tool === 'draw') {
      d.before = this.snapshot();
      const p = this.pitchAt(py), g = this.grid || 60 / this.bpm;
      const s = Math.max(0, this.grid ? Math.floor(this.tAt(px) / g) * g : this.tAt(px));
      const n = { start: s, end: s + (this.grid || 60 / this.bpm), pitch: p, velocity: 80 };
      this.notes.push(n); this.sel = this.notes.length - 1;
      d.kind = 'end'; d.i = this.sel; d.orig = { ...n }; d.changed = true; d.created = true;
      this.cb.onAudition(p, 80); this.cb.onSelect(n);
      this.draw(); return;
    }
    d.kind = 'pan'; d.tt0 = this.t0; d.top0 = this.top;
  }
  move(e) {
    if (!this.pointers.has(e.pointerId)) return;
    e.preventDefault();
    const [px, py] = this.local(e);
    this.pointers.set(e.pointerId, [px, py]);
    const d = this.drag; if (!d) return;
    this.followHold = performance.now() + 2500;
    if (d.kind === 'pinch') {
      if (this.pointers.size < 2) return;
      const [a, b] = [...this.pointers.values()];
      const dist = Math.abs(a[0] - b[0]) || 1;
      this.pps = Math.max(8, Math.min(800, d.pps0 * dist / d.d0));
      this.t0 = Math.max(0, d.mid - (d.midX - KW) / this.pps);
      this.top = Math.max(30, Math.min(108, d.top0 + ((a[1] + b[1]) / 2 - d.my) / this.rowH));
      this.draw(); return;
    }
    if (Math.abs(px - d.x0) + Math.abs(py - d.y0) > 6) d.moved = true;
    if (d.kind === 'seek') { this.cb.onSeek(Math.max(0, Math.min(this.dur, this.tAt(px)))); return; }
    if (d.kind === 'pan') {
      this.t0 = Math.max(0, d.tt0 - (px - d.x0) / this.pps);
      this.top = Math.max(30, Math.min(108, d.top0 + (py - d.y0) / this.rowH));
      this.draw(); return;
    }
    if (d.kind === 'erase') { const i = this.hit(px, py); if (i >= 0) this.erase(i, d); return; }
    if (d.kind === 'key') return;
    if (!d.moved && !d.created) return;
    const n = this.notes[d.i], o = d.orig, dt = (px - d.x0) / this.pps;
    const minLen = Math.max(this.grid || 0, 0.03);
    if (d.kind === 'move') {
      const len = o.end - o.start;
      const s = Math.max(0, this.snap(o.start + dt));
      const p = Math.max(21, Math.min(108, o.pitch + Math.round((d.y0 - py) / this.rowH)));
      if (p !== n.pitch) this.cb.onAudition(p, n.velocity);
      n.start = s; n.end = s + len; n.pitch = p;
    } else if (d.kind === 'end') {
      n.end = Math.max(n.start + minLen, this.snap(o.end + dt));
    } else if (d.kind === 'start') {
      n.start = Math.max(0, Math.min(n.end - minLen, this.snap(o.start + dt)));
    }
    d.changed = true;
    this.draw();
  }
  up(e) {
    this.pointers.delete(e.pointerId);
    const d = this.drag;
    if (!d) return;
    if (d.kind === 'pinch') { if (this.pointers.size === 0) this.drag = null; return; }
    if (this.pointers.size) return;
    this.drag = null;
    if (d.kind === 'pan' && !d.moved) { this.sel = -1; this.cb.onSelect(null); this.draw(); }
    if (d.changed) {
      this.sortKeepSel();
      this.cb.onChange(this.notes, d.before);
    }
  }
  erase(i, d) {
    if (!d.before) d.before = this.snapshot();
    this.notes.splice(i, 1); this.sel = -1; d.changed = true; this.cb.onSelect(null); this.draw();
  }
  deleteSelected() {
    if (this.sel < 0) return;
    const before = this.snapshot();
    this.notes.splice(this.sel, 1); this.sel = -1; this.cb.onSelect(null);
    this.cb.onChange(this.notes, before); this.draw();
  }
  snapshot() { return this.notes.map(n => ({ ...n })); }
  sortKeepSel() {
    const s = this.notes[this.sel];
    this.notes.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    this.sel = s ? this.notes.indexOf(s) : -1;
  }

  // ---- playback ----
  setPos(t, playing) {
    this.pos = t; this.playing = playing;
    const W = this.cv.clientWidth - KW, span = W / this.pps;
    if (playing && performance.now() > this.followHold && (t < this.t0 || t > this.t0 + span * 0.85)) this.t0 = Math.max(0, t - span * 0.15);
    this.draw();
  }

  // ---- drawing ----
  draw() {
    const cv = this.cv, g = this.g, dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const C = this.colors;
    g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
    const pLo = Math.floor(this.top - (H - RH) / this.rowH), pHi = Math.ceil(this.top);
    // rows
    for (let p = pLo; p <= pHi; p++) {
      const y = this.y(p);
      if (BLACK.includes(((p % 12) + 12) % 12)) { g.fillStyle = 'rgba(127,127,127,.12)'; g.fillRect(KW, y, W - KW, this.rowH); }
      if (p % 12 === 0) { g.fillStyle = C.line; g.fillRect(KW, y + this.rowH - 1, W - KW, 1); }
    }
    // recording loudness
    if (this.env) {
      g.fillStyle = 'rgba(127,127,127,.22)';
      for (let px = KW; px < W; px += 2) {
        const i = Math.floor(this.tAt(px) * 100); if (i < 0 || i >= this.env.length) continue;
        const h = this.env[i] * (H - RH) * 0.3; g.fillRect(px, H - h, 2, h);
      }
    }
    // beat grid
    const beat = 60 / this.bpm, tEnd = this.tAt(W);
    const step = this.pps * beat < 14 ? 4 : 1;
    g.font = '11px system-ui, sans-serif'; g.textBaseline = 'middle';
    for (let b = Math.max(0, Math.floor(this.t0 / beat / step) * step); b * beat <= tEnd; b += step) {
      const x = this.x(b * beat); if (x < KW) continue;
      const bar = b % 4 === 0;
      g.fillStyle = bar ? C.line : 'rgba(127,127,127,.18)'; g.fillRect(x, RH, 1, H - RH);
      if (bar && this.pps * beat * 4 > 26) { g.fillStyle = C.ink; g.fillText(String(b / 4 + 1), x + 3, RH / 2); }
    }
    if (this.dur) { const xe = this.x(this.dur); if (xe < W) { g.fillStyle = 'rgba(127,127,127,.25)'; g.fillRect(xe, RH, W - xe, H - RH); } }
    // the other model's notes, as outlines
    if (this.other) {
      g.strokeStyle = C.b; g.lineWidth = 1.5;
      for (const n of this.other) { const x0 = this.x(n.start), x1 = this.x(n.end); if (x1 < KW || x0 > W) continue; g.strokeRect(x0 + .75, this.y(n.pitch) + 1.75, Math.max(x1 - x0 - 1.5, 2), this.rowH - 3.5); }
    }
    // notes
    this.notes.forEach((n, i) => {
      const x0 = this.x(n.start), x1 = this.x(n.end); if (x1 < KW || x0 > W) return;
      const y = this.y(n.pitch);
      g.globalAlpha = 0.5 + 0.5 * (n.velocity / 127); g.fillStyle = C.a;
      g.fillRect(x0, y + 1, Math.max(x1 - x0, 3), this.rowH - 2); g.globalAlpha = 1;
      if (i === this.sel) {
        g.strokeStyle = C.ink; g.lineWidth = 2; g.strokeRect(x0 + 1, y + 1, Math.max(x1 - x0, 3) - 2, this.rowH - 2);
        g.fillStyle = C.ink; g.fillRect(x1 - 4, y + 3, 3, this.rowH - 6);
      }
    });
    // keyboard and ruler
    g.fillStyle = C.bg; g.fillRect(0, RH, KW, H - RH);
    for (let p = pLo; p <= pHi; p++) {
      const y = this.y(p), black = BLACK.includes(((p % 12) + 12) % 12);
      g.fillStyle = black ? C.ink : 'rgba(127,127,127,.08)'; g.fillRect(0, y + 0.5, black ? KW * 0.6 : KW, this.rowH - 1);
      if (p % 12 === 0) { g.fillStyle = C.ink; g.fillText('C' + (p / 12 - 1), 4, y + this.rowH / 2); }
    }
    g.fillStyle = C.bg; g.fillRect(0, 0, W, RH); g.fillStyle = C.line; g.fillRect(0, RH - 1, W, 1);
    g.fillStyle = C.ink;
    for (let b = Math.max(0, Math.floor(this.t0 / beat / 4) * 4); b * beat <= tEnd; b += 4) {
      const x = this.x(b * beat); if (x >= KW && this.pps * beat * 4 > 26) g.fillText(String(b / 4 + 1), x + 3, RH / 2);
    }
    // playhead
    const xp = this.x(this.pos);
    if (xp >= KW) { g.fillStyle = C.ink; g.fillRect(xp - 1, 0, 2, H); g.beginPath(); g.moveTo(xp - 6, 0); g.lineTo(xp + 6, 0); g.lineTo(xp, 8); g.fill(); }
  }
}
