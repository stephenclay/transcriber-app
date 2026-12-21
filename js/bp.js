// Runs the Basic Pitch model and returns its raw output (note and onset likelihoods per frame),
// which bpnotes.js turns into notes with adjustable settings.
let mod = null, model = null;
export async function runBasicPitch(a22, onProgress) {
  if (!mod) mod = await import('../vendor/basicpitch.min.mjs');
  const { tf, BasicPitch } = mod;
  if (!model) {
    try { await tf.setBackend('webgl'); } catch (e) { await tf.setBackend('cpu'); }
    await tf.ready();
    model = await tf.loadGraphModel(new URL('../models/basicpitch/model.json', import.meta.url).href);
  }
  const bp = new BasicPitch(model);
  const frames = [], onsets = [];
  await bp.evaluateModel(a22, (f, o) => { frames.push(...f); onsets.push(...o); }, p => onProgress && onProgress(p));
  const n = frames.length, F = new Float32Array(n * 88), O = new Float32Array(n * 88);
  for (let t = 0; t < n; t++) { F.set(frames[t], t * 88); O.set(onsets[t], t * 88); }
  return { frames: F, onsets: O, nFrames: n, backend: tf.getBackend() };
}
