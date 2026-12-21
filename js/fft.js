// Radix-2 FFT for real input, returning the power spectrum |X[k]|^2 for k = 0..N/2.
export function makeRfft(N) {
  const bits = Math.log2(N) | 0;
  const rev = new Uint32Array(N);
  for (let i = 0; i < N; i++) { let r = 0, v = i; for (let b = 0; b < bits; b++) { r = (r << 1) | (v & 1); v >>= 1; } rev[i] = r; }
  const cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
  for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos(-2 * Math.PI * i / N); sin[i] = Math.sin(-2 * Math.PI * i / N); }
  return { N, rev, cos, sin, re: new Float64Array(N), im: new Float64Array(N) };
}

export function rfftPowerInto(plan, x, out) {
  const { N, rev, cos, sin, re, im } = plan;
  for (let i = 0; i < N; i++) { re[rev[i]] = x[i]; im[rev[i]] = 0; }
  for (let size = 2; size <= N; size <<= 1) {
    const half = size >> 1, step = N / size;
    for (let i = 0; i < N; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const a = i + j, b = a + half;
        const tr = re[b] * cos[k] - im[b] * sin[k];
        const ti = re[b] * sin[k] + im[b] * cos[k];
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
      }
    }
  }
  for (let k = 0; k <= N / 2; k++) out[k] = re[k] * re[k] + im[k] * im[k];
}
