// Runs Transkun off the main thread, so the app stays responsive while it works.
import * as ort from '../vendor/ort/ort.wasm.min.mjs';
import { Transkun } from './transkun.js';
import { TK_FILES } from './models.js';

let tk = null;
const base = new URL('../models/transkun/', import.meta.url);

async function bytes(name) {
  const r = await fetch(new URL(name, base));
  if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return new Uint8Array(await r.arrayBuffer());
}

async function load(threads) {
  const parts = await Promise.all(TK_FILES.backbone.map(bytes));
  const backbone = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0; for (const p of parts) { backbone.set(p, o); o += p.length; }
  const assets = { backbone, scorer: await bytes(TK_FILES.scorer) };
  for (const n of TK_FILES.consts) { const b = await bytes(n + '.bin'); assets[n] = new Float32Array(b.buffer, b.byteOffset, b.length / 4); }
  ort.env.wasm.wasmPaths = new URL('../vendor/ort/', import.meta.url).href;
  ort.env.wasm.numThreads = threads;
  return Transkun.create(ort, assets, { executionProviders: ['wasm'], graphOptimizationLevel: 'all', enableCpuMemArena: false, enableMemPattern: true });
}

self.onmessage = async e => {
  const m = e.data;
  try {
    if (!tk) {
      const want = self.crossOriginIsolated ? Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1)) : 1;
      try { tk = await load(want); self.postMessage({ type: 'info', threads: want }); }
      catch (err) {
        if (want === 1) throw err;
        tk = await load(1); self.postMessage({ type: 'info', threads: 1, note: 'multi-threading failed: ' + err.message });
      }
    }
    if (m.type === 'run') {
      const t0 = performance.now();
      const notes = await tk.transcribe(m.audio, { onProgress: p => self.postMessage({ type: 'progress', p }) });
      self.postMessage({ type: 'done', notes, secs: (performance.now() - t0) / 1000 });
    } else if (m.type === 'warm') self.postMessage({ type: 'ready' });
  } catch (err) {
    self.postMessage({ type: 'error', message: String(err && err.message || err) });
  }
};
