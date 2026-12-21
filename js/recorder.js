// Records the microphone as raw samples (no compression, no voice processing).
export async function startRecording(ctx, onLevel) {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
  });
  const src = ctx.createMediaStreamSource(stream);
  const proc = ctx.createScriptProcessor(4096, 1, 1);
  const mute = ctx.createGain(); mute.gain.value = 0;
  const chunks = [];
  let n = 0;
  proc.onaudioprocess = ev => {
    const d = ev.inputBuffer.getChannelData(0);
    chunks.push(d.slice()); n += d.length;
    let pk = 0; for (let i = 0; i < d.length; i++) { const a = Math.abs(d[i]); if (a > pk) pk = a; }
    onLevel && onLevel(pk, n / ctx.sampleRate);
  };
  src.connect(proc); proc.connect(mute); mute.connect(ctx.destination);
  return {
    rate: ctx.sampleRate,
    stop() {
      proc.onaudioprocess = null;
      try { src.disconnect(); proc.disconnect(); mute.disconnect(); } catch (e) {}
      stream.getTracks().forEach(t => t.stop());
      const out = new Float32Array(n); let o = 0;
      for (const c of chunks) { out.set(c, o); o += c.length; }
      return out;
    },
  };
}
