// Standard MIDI file (format 0, one track, 480 ticks per quarter note) from a list of notes in seconds.
export function makeMidi(notes, { bpm = 120, name = 'Piano', program = 0 } = {}) {
  const PPQ = 480, tick = s => Math.max(0, Math.round(s * bpm / 60 * PPQ));
  const ev = [];
  for (const n of notes) {
    const a = tick(n.start), b = Math.max(tick(n.end), a + 1), v = Math.max(1, Math.min(127, n.velocity | 0 || 80));
    ev.push({ t: a, order: 1, data: [0x90, n.pitch, v] });
    ev.push({ t: b, order: 0, data: [0x80, n.pitch, 0] });  // offs before ons at the same tick
  }
  ev.sort((x, y) => x.t - y.t || x.order - y.order);
  const body = [];
  const vlq = n => { const out = [n & 0x7f]; while ((n >>= 7)) out.unshift((n & 0x7f) | 0x80); return out; };
  const meta = (type, bytes) => body.push(0, 0xff, type, ...vlq(bytes.length), ...bytes);
  meta(0x03, [...new TextEncoder().encode(name)].slice(0, 120));
  const us = Math.round(60000000 / bpm);
  meta(0x51, [(us >> 16) & 255, (us >> 8) & 255, us & 255]);
  meta(0x58, [4, 2, 24, 8]);
  body.push(0, 0xc0, program);
  let last = 0;
  for (const e of ev) { body.push(...vlq(e.t - last), ...e.data); last = e.t; }
  body.push(0, 0xff, 0x2f, 0);
  const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
  const head = [0x4d, 0x54, 0x68, 0x64, ...u32(6), 0, 0, 0, 1, (PPQ >> 8) & 255, PPQ & 255];
  const trk = [0x4d, 0x54, 0x72, 0x6b, ...u32(body.length), ...body];
  return new Uint8Array([...head, ...trk]);
}
