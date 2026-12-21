// Transkun piano transcription (Yujia Yan, MIT licence) running in the browser.
// The neural network runs through ONNX Runtime; the mel front end, the semi-CRF
// Viterbi decode and the velocity/timing heads are ported here from the Python code.
import { rfftPowerInto, makeRfft } from './fft.js';

const FS = 44100, HOP = 1024, WIN = 4096, NMEL = 229, NCH = 6, NBIN = WIN / 2 + 1;
const PITCHES = [-64, -67]; for (let p = 21; p <= 108; p++) PITCHES.push(p);
const NSYM = PITCHES.length, D = 256;

export class Transkun {
  // ort: onnxruntime namespace; assets: {backbone, scorer: Uint8Array, windows, freq2mels, vel0_w ...: Float32Array}
  // The network is split in two: the backbone gives per-pitch features, and the scorer turns
  // those into note-interval scores a few pitches at a time, so memory stays modest on a phone.
  static async create(ort, assets, sessionOptions = {}) {
    const t = new Transkun();
    t.ort = ort;
    t.backbone = await ort.InferenceSession.create(assets.backbone, sessionOptions);
    t.scorer = await ort.InferenceSession.create(assets.scorer, sessionOptions);
    Object.assign(t, { win: assets.windows, f2m: assets.freq2mels,
      v0w: assets.vel0_w, v0b: assets.vel0_b, v3w: assets.vel3_w, v3b: assets.vel3_b,
      o0w: assets.of0_w, o0b: assets.of0_b, o3w: assets.of3_w, o3b: assets.of3_b });
    t.rfft = makeRfft(WIN);
    // sparse mel filterbank: per mel band, the bins with non-zero weight
    t.melLo = new Int32Array(NMEL); t.melW = [];
    for (let m = 0; m < NMEL; m++) {
      let lo = -1, hi = -1;
      for (let b = 0; b < NBIN; b++) if (t.f2m[b * NMEL + m] !== 0) { if (lo < 0) lo = b; hi = b; }
      if (lo < 0) { lo = 0; hi = -1; }
      const w = new Float64Array(hi - lo + 1);
      for (let b = lo; b <= hi; b++) w[b - lo] = t.f2m[b * NMEL + m];
      t.melLo[m] = lo; t.melW.push(w);
    }
    return t;
  }

  // x: Float32Array mono at 44.1 kHz. onProgress(fraction). Returns [{start,end,pitch,velocity}]
  async transcribe(x, { segmentSize = 16, step = 8, onProgress } = {}) {
    const padBegin = segmentSize - step;
    const padN = Math.ceil(padBegin * FS);
    const nSample = x.length + 2 * padN;
    const xp = new Float32Array(nSample); xp.set(x, padN);
    const stepSize = Math.ceil(step * FS / HOP) * HOP;
    const segLen = Math.ceil(segmentSize * FS);
    const lastFrameIdx = Math.round(segLen / HOP);
    let startPos = new Array(NSYM).fill(Math.floor(padBegin * FS / HOP));
    const byPitch = new Map();
    const nSeg = Math.ceil(nSample / stepSize);
    let segNo = 0;
    for (let i = 0; i < nSample; i += stepSize) {
      const beginTime = i / FS - padBegin;
      const slice = new Float32Array(segLen);
      slice.set(xp.subarray(i, Math.min(i + segLen, nSample)));
      const { notes, lastP } = await this.transcribeSegment(slice, startPos, lastFrameIdx);
      startPos = lastP.map(k => Math.max(k - Math.floor(stepSize / HOP), 0));
      for (const e of notes) {
        e.start = Math.max(e.start + beginTime, 0);
        e.end = Math.max(e.end + beginTime, e.start);
        const list = byPitch.get(e.pitch) || []; byPitch.set(e.pitch, list);
        if (list.length) {
          const last = list[list.length - 1];
          if (e.start < last.end) {
            if (e.hasOnset) list[list.length - 1] = e;
            else { last.hasOffset = e.hasOffset; last.end = Math.max(e.end, last.end); }
            continue;
          }
        }
        if (e.hasOnset) list.push(e);
      }
      segNo++;
      onProgress && onProgress(segNo / nSeg);
      await new Promise(r => setTimeout(r, 0));
    }
    const out = [];
    for (const list of byPitch.values()) for (const e of list)
      if (e.pitch > 0) out.push({ start: e.start, end: e.end, pitch: e.pitch, velocity: e.velocity });
    out.sort((a, b) => a.start - b.start || a.pitch - b.pitch);
    return out;
  }

  features(slice) {
    // frames with half-window left padding, as transkun.Util.makeFrame
    const nFrame = Math.ceil(slice.length / HOP) + 1;
    const padded = new Float32Array((nFrame - 1) * HOP + WIN);
    padded.set(slice, WIN / 2);
    // gain normalisation over all frame samples (mean, unbiased std)
    let s = 0, s2 = 0; const n = nFrame * WIN;
    for (let f = 0; f < nFrame; f++) { const o = f * HOP;
      for (let k = 0; k < WIN; k++) { const v = padded[o + k]; s += v; s2 += v * v; } }
    const mean = s / n, std = Math.sqrt(Math.max(s2 - n * mean * mean, 0) / (n - 1));
    const inv = 1 / (std + 1e-8);
    const feats = new Float32Array(nFrame * NMEL * NCH);
    const buf = new Float64Array(WIN), pow = new Float64Array(NBIN);
    const scale = 1 / WIN; // ortho norm (1/sqrt(N)) squared
    const lnEps = Math.log(1e-5);
    for (let f = 0; f < nFrame; f++) {
      const o = f * HOP;
      for (let c = 0; c < NCH; c++) {
        const w = this.win.subarray(c * WIN, (c + 1) * WIN);
        for (let k = 0; k < WIN; k++) buf[k] = (padded[o + k] - mean) * inv * w[k];
        rfftPowerInto(this.rfft, buf, pow);
        // mel: pow[NBIN] @ f2m[NBIN, NMEL]
        for (let m = 0; m < NMEL; m++) {
          const w = this.melW[m], lo = this.melLo[m]; let acc = 0;
          for (let k = 0; k < w.length; k++) acc += pow[lo + k] * w[k];
          feats[(f * NMEL + m) * NCH + c] = (Math.log(acc * scale + 1e-5) - lnEps) / (-lnEps);
        }
      }
    }
    return { feats, nFrame };
  }

  async transcribeSegment(slice, forcedStartPos, lastFrameIdx) {
    const { feats, nFrame: T } = this.features(slice);
    const res = await this.backbone.run({ feats: new this.ort.Tensor('float32', feats, [1, T, NMEL, NCH]) });
    const ctx = res.ctx.data;
    const paths = [];
    const CHUNK = 10;
    for (let s0 = 0; s0 < NSYM; s0 += CHUNK) {
      const n = Math.min(CHUNK, NSYM - s0);
      const out = await this.scorer.run({ ctx: new this.ort.Tensor('float32', ctx.subarray(s0 * T * D, (s0 + n) * T * D), [n, T, D]) });
      const S = out.S.data;
      for (let k = 0; k < n; k++) paths.push(viterbiBackward(S.subarray(k * T * T, (k + 1) * T * T), T, forcedStartPos[s0 + k]));
      out.S.dispose && out.S.dispose();
    }
    const frameDur = HOP / FS;
    const notes = [], lastP = [];
    const xin = new Float32Array(3 * D), h = new Float32Array(512);
    for (let j = 0; j < NSYM; j++) {
      let lastEnd = 0, curLastP = 0;
      for (const [a, b] of paths[j]) {
        const ca = (j * T + a) * D, cb = (j * T + b) * D;
        for (let d = 0; d < D; d++) { const u = ctx[ca + d], v = ctx[cb + d];
          xin[d] = u; xin[D + d] = v; xin[2 * D + d] = u * v; }
        const velLogits = mlp(xin, this.v0w, this.v0b, this.v3w, this.v3b, 128, h);
        let vel = 0; for (let k = 1; k < 128; k++) if (velLogits[k] > velLogits[vel]) vel = k;
        const of = mlp(xin, this.o0w, this.o0b, this.o3w, this.o3b, 4, h);
        const off0 = cbOffset(of[0]), off1 = cbOffset(of[1]);
        const pres0 = of[2] > 0, pres1 = of[3] > 0;
        let start = (a + off0) * frameDur, end = (b + off1) * frameDur;
        const hasOnset = a > 0 || pres0, hasOffset = b < lastFrameIdx || pres1;
        start = Math.max(start, lastEnd); end = Math.max(end, start + 1e-8); lastEnd = end;
        notes.push({ start, end, pitch: PITCHES[j], velocity: vel, hasOnset, hasOffset });
        if (hasOffset) curLastP = b;
      }
      lastP.push(curLastP);
    }
    notes.sort((x, y) => x.start - y.start || x.end - y.end || x.pitch - y.pitch);
    return { notes, lastP };
  }
}

// Semi-CRF Viterbi (backward version) for one pitch. S layout [end][begin], noise score zero.
const qBuf = { T: 0 };
function viterbiBackward(S, T, start) {
  if (qBuf.T !== T) { qBuf.q = new Float32Array(T); qBuf.ptr = new Int32Array(T); qBuf.T = T; }
  const q = qBuf.q, ptr = qBuf.ptr;
  const diag = p => S[p * T + p];
  let d = diag(T - 1); q[T - 1] = d > 0 ? d : 0;
  for (let p = T - 2; p >= 0; p--) {
    let best = q[p + 1], arg = -1; // skip wins ties
    for (let j = p + 1, o = (p + 1) * T + p; j < T; j++, o += T) {
      const v = q[j] + S[o];
      if (v > best) { best = v; arg = j; }
    }
    d = diag(p); q[p] = best + (d > 0 ? d : 0); ptr[p] = arg;
  }
  const r = []; let j = start;
  while (j < T - 1) {
    const sel = ptr[j];
    if (diag(j) > 0) r.push([j, j]);
    if (sel < 0) j += 1; else { r.push([j, sel]); j = sel; }
  }
  if (diag(T - 1) > 0) r.push([T - 1, T - 1]);
  return r;
}

function erf(x) { // Abramowitz & Stegun 7.1.26 refined (max err ~1.2e-7)
  const s = x < 0 ? -1 : 1; x = Math.abs(x);
  const t = 1 / (1 + 0.5 * x);
  const y = 1 - t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 +
    t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return s * y;
}
function mlp(x, w0, b0, w3, b3, nOut, h) {
  const nIn = x.length, nH = b0.length;
  for (let i = 0; i < nH; i++) { let a = b0[i]; const o = i * nIn;
    for (let k = 0; k < nIn; k++) a += w0[o + k] * x[k];
    h[i] = 0.5 * a * (1 + erf(a / Math.SQRT2)); }
  const out = new Float32Array(nOut);
  for (let i = 0; i < nOut; i++) { let a = b3[i]; const o = i * nH;
    for (let k = 0; k < nH; k++) a += w3[o + k] * h[k]; out[i] = a; }
  return out;
}
// ContinuousBernoulli(logits).mean, rescaled as in Transkun
function cbOffset(logit) {
  const p = Math.min(Math.max(1 / (1 + Math.exp(-logit)), 1.1920929e-7), 1 - 1.1920929e-7);
  let m;
  if (p > 0.499 && p < 0.501) { const x = p - 0.5; m = 0.5 + (1 / 3 + 16 / 45 * x * x) * x; }
  else m = p / (2 * p - 1) + 1 / (2 * Math.atanh(1 - 2 * p));
  return Math.min(Math.max((m - 0.5) / 0.99, -0.5), 0.5);
}
