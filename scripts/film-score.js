const RATE = 48000;
export const SCORE_S = 85;

const hz = n => 440 * 2 ** ((n - 69) / 12);
const lerp = (a, b, k) => a + (b - a) * k;
const seeded = seed => () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };

export async function renderScore({ cues = [0.24, 0.76, 1.36, 1.93, 2.6] } = {}) {
  const ac = new OfflineAudioContext(2, RATE * SCORE_S, RATE);
  const rand = seeded(4242);
  const gain = (v, to) => { const g = ac.createGain(); g.gain.value = v; if (to) g.connect(to); return g; };
  const filter = (type, f, q = 0.7, to) => { const n = ac.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; if (to) n.connect(to); return n; };

  const clip = ac.createWaveShaper();
  clip.curve = Float32Array.from({ length: 2049 }, (_, i) => Math.tanh((i / 1024 - 1) * 1.25) / Math.tanh(1.25));
  clip.oversample = "4x";
  const glue = ac.createDynamicsCompressor();
  glue.threshold.value = -16;
  glue.ratio.value = 3;
  glue.attack.value = 0.006;
  glue.release.value = 0.16;
  const out = gain(0.64, ac.destination);
  clip.connect(out);
  glue.connect(clip);
  const master = gain(0.9, glue);

  const noise = ac.createBuffer(2, RATE * 4, RATE);
  for (let ch = 0; ch < 2; ch++) { const d = noise.getChannelData(ch); for (let i = 0; i < d.length; i++) d[i] = rand() * 2 - 1; }
  const hall = ac.createBuffer(2, RATE * 3, RATE);
  for (let ch = 0; ch < 2; ch++) {
    const d = hall.getChannelData(ch);
    let low = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / RATE, a = Math.exp(-t * 2.3) * Math.min(1, t / 0.012);
      low += ((rand() * 2 - 1) - low) * lerp(0.75, 0.12, Math.min(1, t / 1.6));
      d[i] = low * a;
    }
  }
  const verb = ac.createConvolver();
  verb.buffer = hall;
  verb.connect(gain(0.5, master));
  const wet = (node, v) => { const g = gain(v, verb); node.connect(g); return node; };

  const drums = gain(1, master), fx = gain(1, master), bassBus = gain(1, master), room = gain(1, master);
  const music = gain(1, master);
  wet(room, 0.45);
  wet(music, 0.22);
  wet(fx, 0.2);
  const duck = (t, depth = 0.45) => {
    for (const bus of [music, bassBus]) {
      bus.gain.setValueAtTime(depth, t);
      bus.gain.linearRampToValueAtTime(1, t + 0.21);
    }
  };

  const env = (param, t, a, peak, d, floor = 0.0001) => {
    param.setValueAtTime(floor, t);
    param.linearRampToValueAtTime(peak, t + a);
    param.exponentialRampToValueAtTime(Math.max(floor, 0.0001), t + a + d);
  };
  const osc = (type, f, t, end, to, detune = 0) => {
    const o = ac.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    o.detune.value = detune;
    o.connect(to);
    o.start(t);
    o.stop(end);
    return o;
  };
  const hiss = (t, len, to, rate = 1) => {
    const n = ac.createBufferSource();
    n.buffer = noise;
    n.loop = true;
    n.playbackRate.value = rate;
    n.connect(to);
    n.start(t, rand() * 3);
    n.stop(t + len);
    return n;
  };
  const pan = (p, to) => { const n = ac.createStereoPanner(); n.pan.value = p; n.connect(to); return n; };

  const queue = [];
  let playing = false;
  const later = fn => (t, ...rest) => { if (playing) fn(t, ...rest); else queue.push([t, () => fn(t, ...rest)]); };
  const at = later((t, fn) => fn(t));

  const kick = later((t, g = 1) => {
    const a = gain(0, drums);
    env(a.gain, t, 0.002, 0.95 * g, 0.3);
    const o = osc("sine", 165, t, t + 0.36, a);
    o.frequency.exponentialRampToValueAtTime(47, t + 0.1);
    const c = gain(0, filter("highpass", 2200, 0.7, drums));
    env(c.gain, t, 0.001, 0.22 * g, 0.018);
    hiss(t, 0.05, c);
    duck(t);
  });
  const clap = later((t, g = 1) => {
    const f = filter("bandpass", 1750, 0.9, wet(gain(1, drums), 0.25));
    for (const [dt, v, d] of [[0, 0.4, 0.012], [0.012, 0.4, 0.012], [0.025, 0.75, 0.15]]) {
      const a = gain(0, f);
      env(a.gain, t + dt, 0.001, v * g, d);
      hiss(t + dt, d + 0.05, a);
    }
  });
  const snare = later((t, g = 1) => {
    const a = gain(0, filter("highpass", 900, 0.7, drums));
    env(a.gain, t, 0.001, 0.4 * g, 0.11);
    hiss(t, 0.16, a);
    const b = gain(0, drums);
    env(b.gain, t, 0.001, 0.3 * g, 0.07);
    osc("triangle", 210, t, t + 0.12, b).frequency.exponentialRampToValueAtTime(140, t + 0.08);
  });
  const hat = later((t, g = 1, open = false) => {
    const a = gain(0, filter("highpass", 8200, 0.7, pan(rand() * 0.5 - 0.25, drums)));
    env(a.gain, t, 0.001, 0.17 * g, open ? 0.2 : 0.035);
    hiss(t, open ? 0.3 : 0.08, a, 1.3);
  });
  const tom = later((t, f, g = 1) => {
    const a = gain(0, wet(gain(1, drums), 0.3));
    env(a.gain, t, 0.002, 0.8 * g, 0.42);
    osc("sine", f * 1.7, t, t + 0.55, a).frequency.exponentialRampToValueAtTime(f, t + 0.09);
    const b = gain(0, filter("lowpass", 900, 0.7, drums));
    env(b.gain, t, 0.001, 0.3 * g, 0.05);
    hiss(t, 0.1, b);
  });
  const tick = later((t, f = 2600, g = 1, p = 0) => {
    const a = gain(0, pan(p, fx));
    env(a.gain, t, 0.001, 0.16 * g, 0.028);
    osc("triangle", f, t, t + 0.06, a);
    const b = gain(0, filter("bandpass", f * 1.6, 3, a));
    b.gain.value = 0;
    env(b.gain, t, 0.001, 1.6, 0.012);
    hiss(t, 0.04, b);
  });
  const wood = later((t, f = 900, g = 1, p = 0) => {
    const a = gain(0, pan(p, fx));
    env(a.gain, t, 0.001, 0.52 * g, 0.075);
    osc("sine", f, t, t + 0.14, a);
    osc("sine", f * 2.71, t, t + 0.05, gain(0.35, a));
  });
  const bell = later((t, n, g = 1, d = 1.6, to = room) => {
    [[1, 1, 1], [2.002, 0.5, 0.7], [2.99, 0.3, 0.5], [4.2, 0.2, 0.32], [5.43, 0.12, 0.2]].forEach(([k, v, s]) => {
      const a = gain(0, to);
      env(a.gain, t, 0.002, 0.15 * g * v, d * s);
      osc("sine", hz(n) * k, t, t + d * s + 0.05, a);
    });
  });
  const toll = later((t, g = 1) => {
    [[1, 1, 4], [1.19, 0.6, 3.2], [1.56, 0.5, 2.6], [2.02, 0.7, 2.2], [2.74, 0.4, 1.6], [3.76, 0.22, 1]].forEach(([k, v, d]) => {
      const a = gain(0, room);
      env(a.gain, t, 0.006, 0.2 * g * v, d);
      osc("sine", 98 * k, t, t + d + 0.1, a, rand() * 8 - 4);
    });
  });
  const boom = later((t, g = 1, d = 1.3) => {
    const a = gain(0, fx);
    env(a.gain, t, 0.004, 0.95 * g, d);
    osc("sine", 96, t, t + d + 0.1, a).frequency.exponentialRampToValueAtTime(33, t + d * 0.55);
    const b = gain(0, filter("lowpass", 420, 0.7, room));
    env(b.gain, t, 0.002, 0.65 * g, d * 0.35);
    hiss(t, d * 0.5, b);
  });
  const crash = later((t, g = 1, d = 1.4) => {
    const f = filter("highpass", 3600, 0.7, room), a = gain(0, f);
    env(a.gain, t, 0.002, 0.3 * g, d);
    hiss(t, d + 0.1, a, 1.2);
  });
  const impact = later((t, g = 1) => { boom(t, g); crash(t, g * 0.8); duck(t, 0.3); });
  const whoosh = later((t, len, g = 1, up = true, p = 0) => {
    const f = filter("bandpass", up ? 400 : 4200, 1.1), a = gain(0, pan(p, fx));
    f.connect(a);
    f.frequency.setValueAtTime(up ? 400 : 4200, t);
    f.frequency.exponentialRampToValueAtTime(up ? 5200 : 350, t + len);
    a.gain.setValueAtTime(0.0001, t);
    a.gain.exponentialRampToValueAtTime(0.42 * g, t + len * 0.85);
    a.gain.linearRampToValueAtTime(0.0001, t + len * 1.12);
    hiss(t, len * 1.15, f);
  });
  const riser = later((t, len, g = 1) => {
    whoosh(t, len, g * 0.8);
    const f = filter("lowpass", 700, 4), a = gain(0, music);
    f.connect(a);
    f.frequency.setValueAtTime(500, t);
    f.frequency.exponentialRampToValueAtTime(7000, t + len);
    a.gain.setValueAtTime(0.0001, t);
    a.gain.exponentialRampToValueAtTime(0.13 * g, t + len * 0.97);
    a.gain.linearRampToValueAtTime(0, t + len);
    for (const d of [-9, 9]) osc("sawtooth", hz(45), t, t + len + 0.02, f, d).frequency.exponentialRampToValueAtTime(hz(69), t + len);
  });
  const glide = later((t, len, n0, n1, g = 1, type = "triangle", to = fx) => {
    const a = gain(0, to);
    a.gain.setValueAtTime(0, t);
    a.gain.linearRampToValueAtTime(0.2 * g, t + 0.02);
    a.gain.setValueAtTime(0.2 * g, t + len * 0.8);
    a.gain.linearRampToValueAtTime(0, t + len);
    osc(type, hz(n0), t, t + len + 0.02, a).frequency.exponentialRampToValueAtTime(hz(n1), t + len);
  });

  const pluck = later((t, n, g = 1, d = 0.32, p = 0, bright = 5200) => {
    const a = gain(0, pan(p, music)), f = filter("lowpass", bright, 2.2, a);
    env(a.gain, t, 0.003, 0.15 * g, d);
    f.frequency.setValueAtTime(bright, t);
    f.frequency.exponentialRampToValueAtTime(420, t + d * 0.8);
    for (const c of [-7, 7]) osc("sawtooth", hz(n), t, t + d + 0.05, f, c);
  });
  const pizz = later((t, n, g = 1, p = 0) => {
    const a = gain(0, pan(p, music)), f = filter("lowpass", 2400, 1, a);
    env(a.gain, t, 0.002, 0.95 * g, 0.17);
    f.frequency.setValueAtTime(3200, t);
    f.frequency.exponentialRampToValueAtTime(350, t + 0.12);
    osc("triangle", hz(n), t, t + 0.25, f);
    osc("sawtooth", hz(n), t, t + 0.25, gain(0.35, f));
  });
  const koto = later((t, n, g = 1, p = 0) => {
    const len = Math.round(RATE * 1.1), size = Math.round(RATE / hz(n)), buf = ac.createBuffer(1, len, RATE), d = buf.getChannelData(0);
    for (let i = 0; i < size; i++) d[i] = rand() * 2 - 1;
    for (let i = size; i < len; i++) d[i] = (d[i - size] + d[i - size + 1]) * 0.4975;
    const s = ac.createBufferSource();
    s.buffer = buf;
    const a = gain(0.32 * g, pan(p, room));
    s.connect(a);
    s.start(t);
  });
  const piano = later((t, n, g = 1, d = 2.2, p = 0) => {
    const to = pan(p, room);
    [1, 2, 3, 4, 5, 6, 7].forEach(k => {
      const a = gain(0, to), f = hz(n) * k * Math.sqrt(1 + 0.0004 * k * k), len = d / (1 + (k - 1) * 0.55);
      env(a.gain, t, 0.004, 0.24 * g / k ** 1.45, len);
      if (f < 9000) { osc("sine", f, t, t + len + 0.05, a, rand() * 3 - 1.5); if (k < 4) osc("sine", f, t, t + len + 0.05, gain(0.5, a), 4); }
    });
    const h = gain(0, filter("bandpass", 900 + n * 10, 1.2, to));
    env(h.gain, t, 0.001, 0.09 * g, 0.03);
    hiss(t, 0.06, h);
  });
  const pad = later((t, len, notes, g = 1, cut = 1500, swell = 0.12) => {
    const a = gain(0, music), f = filter("lowpass", cut, 0.8, a);
    a.gain.setValueAtTime(0.0001, t);
    a.gain.linearRampToValueAtTime(0.062 * g, t + swell);
    a.gain.setValueAtTime(0.062 * g, Math.max(t + swell, t + len - 0.12));
    a.gain.linearRampToValueAtTime(0, t + len + 0.1);
    notes.forEach((n, i) => { for (const d of [-13, 0, 12]) osc("sawtooth", hz(n), t, t + len + 0.12, pan(d / 18 + (i % 2 ? 0.15 : -0.15), f), d); });
  });
  const VOWEL = { a: [820, 1180, 2700], o: [480, 860, 2500], e: [520, 1800, 2550], i: [320, 2200, 2950], u: [340, 780, 2300] };
  const choir = later((t, len, notes, g = 1, v = "a", swell = 0.18) => {
    const a = gain(0, room);
    a.gain.setValueAtTime(0.0001, t);
    a.gain.linearRampToValueAtTime(0.3 * g, t + swell);
    a.gain.setValueAtTime(0.3 * g, Math.max(t + swell, t + len - 0.25));
    a.gain.linearRampToValueAtTime(0, t + len + 0.15);
    const forms = VOWEL[v].map((f, i) => filter("bandpass", f, 7, gain([1, 0.55, 0.2][i], a)));
    for (const n of notes) for (const d of [-11, 8]) {
      const s = gain(0.24);
      forms.forEach(f => s.connect(f));
      const o = osc("sawtooth", hz(n), t, t + len + 0.2, s, d);
      const lfo = osc("sine", 5.1 + rand() * 0.7, t, t + len + 0.2, gain(hz(n) * 0.006, o.frequency));
      lfo.detune.value = 0;
    }
  });
  const sing = later((t, len, n, g = 1, v = "a", from = n - 1, to = room) => {
    const a = gain(0, to);
    a.gain.setValueAtTime(0.0001, t);
    a.gain.linearRampToValueAtTime(0.5 * g, t + 0.025);
    a.gain.setValueAtTime(0.45 * g, t + len * 0.7);
    a.gain.linearRampToValueAtTime(0, t + len);
    const s = gain(0.4);
    VOWEL[v].forEach((f, i) => s.connect(filter("bandpass", f, 8, gain([1, 0.6, 0.25][i], a))));
    const o = osc("sawtooth", hz(from), t, t + len + 0.02, s);
    o.frequency.exponentialRampToValueAtTime(hz(n), t + 0.05);
    if (len > 0.3) osc("sine", 5.6, t + 0.15, t + len, gain(hz(n) * 0.012, o.frequency));
  });
  const bass = later((t, len, n, g = 1) => {
    const a = gain(0, bassBus), f = filter("lowpass", 900, 2, a);
    a.gain.setValueAtTime(0.0001, t);
    a.gain.linearRampToValueAtTime(0.34 * g, t + 0.006);
    a.gain.setValueAtTime(0.3 * g, t + len * 0.75);
    a.gain.linearRampToValueAtTime(0, t + len);
    f.frequency.setValueAtTime(1300, t);
    f.frequency.exponentialRampToValueAtTime(260, t + Math.min(0.2, len));
    osc("sawtooth", hz(n), t, t + len + 0.02, gain(0.6, f));
    osc("sine", hz(n), t, t + len + 0.02, a);
  });
  const braam = later((t, len, n, g = 1) => {
    const a = gain(0, room), f = filter("lowpass", 300, 1.5, a);
    a.gain.setValueAtTime(0.0001, t);
    a.gain.linearRampToValueAtTime(0.24 * g, t + 0.03);
    a.gain.setValueAtTime(0.22 * g, t + len * 0.6);
    a.gain.linearRampToValueAtTime(0, t + len);
    f.frequency.setValueAtTime(260, t);
    f.frequency.exponentialRampToValueAtTime(2100, t + 0.09);
    f.frequency.exponentialRampToValueAtTime(320, t + len);
    for (const k of [0, 7, 12]) for (const d of [-16, 0, 15]) osc("sawtooth", hz(n + k), t, t + len + 0.02, f, d);
  });
  const beep = later((t, len, f, g = 1) => {
    const a = gain(0, fx);
    a.gain.setValueAtTime(0, t);
    a.gain.linearRampToValueAtTime(0.13 * g, t + 0.006);
    a.gain.setValueAtTime(0.13 * g, t + len - 0.01);
    a.gain.linearRampToValueAtTime(0, t + len);
    osc("sine", f, t, t + len + 0.01, a);
  });
  const pop = later((t, f0, f1, g = 1, d = 0.09) => {
    const a = gain(0, room);
    env(a.gain, t, 0.004, 0.42 * g, d);
    osc("sine", f0, t, t + d + 0.05, a).frequency.exponentialRampToValueAtTime(f1, t + d * 0.8);
  });
  const air = later((t, len, f, q, g) => {
    const a = gain(0, fx);
    a.gain.setValueAtTime(0.0001, t);
    a.gain.linearRampToValueAtTime(g, t + len * 0.3);
    a.gain.setValueAtTime(g, t + len * 0.7);
    a.gain.linearRampToValueAtTime(0, t + len);
    hiss(t, len, filter("bandpass", f, q, a));
  });
  const beat = (from, to, { claps = true, hats = 1, power = 1 } = {}) => {
    for (let t = from, i = 0; t < to - 0.01; t += 0.5, i++) {
      kick(t, power);
      if (claps && Math.round(t * 2) % 2) clap(t, 0.8 * power);
      if (hats) { hat(t + 0.25, hats, true); hat(t + 0.125, hats * 0.55); hat(t + 0.375, hats * 0.55); }
    }
  };
  const run = (from, to, chord, g = 1, step = 0.125) => {
    for (let t = from, i = 0; t < to - 0.01; t += step, i++) pluck(t, chord[[0, 2, 1, 3, 2, 4, 3, 1][i % 8] % chord.length] + (i % 8 > 5 ? 12 : 0), g * (i % 4 ? 0.7 : 1), 0.24, i % 2 ? 0.45 : -0.45);
  };

  const AM = [57, 60, 64, 67, 71], F = [53, 57, 60, 64, 67], G = [55, 59, 62, 65, 69], EM = [52, 55, 59, 62, 66], C = [48, 55, 60, 64, 67], DM = [50, 57, 60, 65, 69];

  kick(0.13); pluck(0.13, 57, 1.2, 0.5);
  kick(0.75); pluck(0.75, 64, 1.4, 0.5); clap(0.75, 0.5);
  impact(1.5, 0.95); pad(1.5, 1, [45, 57, 60, 64], 1.5, 2400, 0.02); run(1.5, 2.5, AM, 0.8);

  beat(2.5, 7, { claps: false, hats: 0.5, power: 0.85 });
  [57, 60, 64, 67, 72].forEach((n, i) => { pluck(2.5 + i * 0.25, n, 1.4, 0.5, i * 0.3 - 0.6); bell(2.5 + i * 0.25, n + 12, 0.4, 0.6); });
  for (let t = 2.5; t < 6; t += 0.25) bass(t, 0.2, t < 4.5 ? 33 : t < 5.5 ? 29 : 31, t % 0.5 ? 0.9 : 0.5);
  run(4, 6, AM, 0.55);
  crash(6, 0.4, 0.5);
  [69, 72, 74, 76, 81].forEach((n, i) => koto(6 + i * 0.125, n, 0.9, 0.5 - i * 0.25));

  beat(7, 10, { hats: 0.8 });
  [[7, F, 29], [8, G, 31], [9, AM, 33]].forEach(([t, ch, b]) => {
    pad(t, 0.95, ch, 1.4, 2600, 0.02);
    for (let i = 0; i < 4; i++) bass(t + i * 0.25, 0.2, b, i % 2 ? 1 : 0.6);
    run(t, t + 1, ch, 0.7);
  });
  whoosh(7.8, 0.35, 0.8, true, -0.5); whoosh(8.8, 0.35, 0.8, false, 0.5);

  crash(10, 0.35, 0.4); air(10, 0.75, 2400, 0.8, 0.03);
  for (let i = 0; i < 12; i++) tick(10.02 + i * 0.045, 1800 + i * 170, 0.9, i % 2 ? 0.5 : -0.5);
  [[10.75, 69], [11, 72], [11.5, 76]].forEach(([t, n], i) => { kick(t, 0.95); clap(t, 0.6); pad(t, i === 2 ? 0.5 : 0.24, [n - 24, n - 12, n], 1.5, 3000, 0.01); });

  [57, 60, 64, 67, 71].forEach((n, i) => { sing(12.02 + i * 0.125, 0.3, n, 1.2, "aoaoo"[i]); kick(12.02 + i * 0.125, 0.45); });
  choir(12.6, 1.8, [57, 64, 69, 72, 76], 1.5, "a", 0.3);
  boom(12.65, 0.6, 1.4); pad(12.65, 1.75, [45, 52, 57], 1.2, 900, 0.3);

  [0, 0.5, 1, 1.375, 1.75, 2, 2.25].forEach((d, i) => { const t = 14.5 + d; kick(t, 0.7 + i * 0.05); tick(t, 1500 + i * 230, 1.6); pluck(t, 57 + i, 1.1, 0.25); bass(t, 0.2, 33 + i, 0.9); });
  riser(15.2, 1.8, 1);
  impact(17, 1.15); braam(17, 1, 28, 1.3); braam(17, 1, 34, 0.6); clap(17, 1);
  [17.25, 17.5, 17.75].forEach(t => kick(t, 0.8));

  [69, 72, 76, 75, 76, 72, 69, 72, 71, 68, 69, 64].forEach((n, i) => { pizz(18 + i * 0.25, n, 0.85, i % 2 ? 0.35 : -0.35); pizz(18 + i * 0.25, n - 12, 0.4); });
  for (let i = 0; i < 6; i++) { pizz(18 + i * 0.5, [45, 40, 45, 40, 44, 40][i], 1.2); hat(18.25 + i * 0.5, 0.6); }
  [18.75, 19.5, 20.25, 21].forEach((t, i) => wood(t, 760 + i * 90, 1, 0.3));
  [[21, 64, 63], [21.35, 63, 62], [21.7, 62, 61]].forEach(([t, a, b]) => sing(t, 0.3, b, 1.05, "o", a));
  sing(22.05, 0.42, 57, 1.1, "u", 61);

  [[22.5, 72, 67, 48], [24, 69, 62, 45], [25.5, 64, 52, 40]].forEach(([t, a, b, low], i) => {
    const go = i ? 0.29 : 0.02, land = i ? 0.6 : 0.36;
    pizz(t + (i ? 0.02 : 0.1), a, 1.1);
    glide(t + go, land - go, a + 12, b + 7, 0.45, "sine", room);
    pizz(t + land, b, 1.2); bass(t + land, 0.35, low - 12, 0.9);
    for (let k = 0; k < 3; k++) tick(t + k * 0.5, k ? 1500 : 2000, 0.7, k % 2 ? 0.4 : -0.4);
  });
  toll(26.1, 0.8); piano(26.1, 28, 1.2, 2); piano(26.1, 34, 0.7, 2);

  [27, 27.5, 28].forEach((t, i) => { boom(t, 0.95, 0.5); tick(t, 2400, 1.8, -0.4); tick(t + 0.25, 1900, 1.2, 0.4); snare(t, 0.7); braam(t, 0.42, 33 + i, 0.6); });
  riser(27, 1.5, 0.9);

  for (let i = 0; i < 6; i++) { const t = 28.5 + i * 0.25; kick(t, 0.8); tick(t, 2100 + i * 120, 2, i % 2 ? 0.45 : -0.45); bass(t, 0.18, 33 + (i > 3 ? 1 : 0), 1); hat(t + 0.125, 0.8); }
  impact(30, 1.2); braam(30, 1.3, 27, 1.2);
  for (let i = 0; i < 4; i++) { beep(30.02 + i * 0.26, 0.12, 988, 1.1); beep(30.15 + i * 0.26, 0.12, 740, 1.1); }
  glide(31, 0.5, 45, 24, 1.4, "sawtooth");

  for (let n = 2; n <= 37; n++) { const p = (n - 1) / 36; tick(31.5 + (0.1 + 1.2 * (1 - (1 - p) ** (1 / 3))) / 1.05, 1500 + n * 32, 1.9, 0.35); }
  piano(31.5, 45, 1.2, 1.6); piano(31.63, 48, 0.9, 1.4); piano(31.77, 44, 1.1, 1.8); for (let t = 33.5; t < 35.3; t += 0.5) pizz(t, 45 - (t - 33.5) * 2, 0.7);
  for (const t of [32.72, 32.98, 33.24]) for (let k = 0; k < 4; k++) beep(t + k * 0.036, 0.022, 4350, 0.95);
  for (let n = 0; n < 15; n++) { const k = n / 14, t = 33.5 + (0.1 + 1.2 * k ** 1.15) / 1.05; at(t, () => bell(t, [84, 88, 91, 86, 83][n % 5], 1.3, 0.24, pan(rand() * 1.4 - 0.7, fx))); }
  for (const buzz of [34.9, 35.12]) at(buzz, t => { const a = gain(0, fx); env(a.gain, t, 0.01, 0.42, 0.16); osc("square", 74, t, t + 0.19, filter("lowpass", 420, 1, a)); });

  boom(35.5, 0.5, 1.8); air(35.5, 2, 380, 0.7, 0.05); pad(35.5, 1.95, [33, 40], 1.7, 260, 0.6);
  choir(35.98, 1.3, [45, 52], 0.32, "u", 0.5);
  whoosh(36.6, 0.88, 1.5);

  impact(37.5, 1.35); crash(37.5, 1.1, 0.9);
  for (const n of [40, 46, 52, 57, 58, 63, 64, 70]) at(37.5, () => { const a = gain(0, room); env(a.gain, 37.5, 0.003, 0.09, 0.75); osc("sawtooth", hz(n), 37.5, 38.45, filter("lowpass", 3800, 1, a)); });
  for (let i = 0; i < 9; i++) tom(37.62 + i * 0.1, 92 - i * 3, 0.55);

  boom(38.65, 1, 2.6); toll(38.65, 1.1); toll(40.05, 0.75);
  choir(38.8, 2.5, [33, 45, 48, 52], 0.85, "o", 0.8); choir(39.6, 1.7, [53, 56], 0.3, "a", 0.7);
  air(38.5, 3, 220, 0.8, 0.09);

  [..."я не успел"].forEach((ch, i) => { if (ch !== " ") piano(41.5 + (0.1 + i * 0.08) / 1.125, [76, 0, 74, 72, 0, 71, 69, 67, 64, 69][i], 0.75, 2.4, i * 0.1 - 0.45); });
  air(42.3, 3, 3400, 0.35, 0.05); piano(42.75, 52, 0.5, 2.4); piano(43.15, 60, 0.5, 2.2); piano(43.5, 59, 0.55, 2.4);
  for (let i = 0; i < 7; i++) koto(41.5 + (2.45 + i * 0.07) / 1.125, 76 - i * 3, 0.42, 0.6 - i * 0.2);
  glide(44.05, 0.65, 57, 38, 0.35, "sine", room);
  boom(44.8, 0.75, 0.7); wood(44.8, 150, 1.2);
  beep(44.8, 1.55, 880, 0.42);

  [46.5, 47.5, 48.25, 49].forEach((t, i) => {
    beep(t, 0.09, 880, 1 + i * 0.12);
    if (i < 3) { tom(t, 52, 0.95 + i * 0.1); tom(t + 0.19, 46, 0.6 + i * 0.1); }
  });
  [[46.5, [45, 57, 60], 0.45], [47.5, [41, 57, 60, 65], 0.62], [48.25, [43, 59, 62, 67], 0.8]].forEach(([t, ch, g]) => { ch.forEach(n => piano(t, n, g, 2)); pad(t, 1, ch, g * 1.2, 700 + g * 1200, 0.3); });
  riser(47.8, 1.2, 0.9);
  impact(49, 1.15); [36, 48, 60, 64, 67, 72].forEach(n => piano(49, n, 0.85, 2.6)); choir(49, 1, [60, 64, 67, 72], 0.9, "a", 0.05); pad(49, 1, C, 1.6, 3200, 0.02);

  [..."Опоздатьможет каждый."].forEach((ch, i) => { if (ch !== " ") tick(50 + (0.08 + i * 0.042) / 1.2, 1300 + rand() * 500, 0.55, rand() - 0.5); });
  [..."А подняться сможешь ты."].forEach((ch, i) => { if (ch !== " ") tick(52 + (0.08 + i * 0.042) / 1.2, 1700 + rand() * 500, 0.7, rand() - 0.5); });
  [[50, [41, 57, 60, 64], 72], [51, [40, 55, 60, 64], 71], [52, [38, 57, 60, 65], 69], [53, [43, 59, 62, 67], 74]].forEach(([t, ch, top], i) => {
    ch.forEach((n, k) => piano(t + k * 0.012, n, 0.62 + i * 0.07, 2, k * 0.2 - 0.3)); piano(t, top, 0.85, 1.8); piano(t + 0.5, top + [4, 5, 3, 5][i], 0.65, 1.6);
    pad(t, 1, ch, 0.9 + i * 0.25, 900 + i * 450, 0.35); kick(t, 0.35 + i * 0.12);
  });
  choir(52, 2, [57, 62, 65, 69], 0.5, "a", 0.7);

  [[54, 41, F], [54.5, 41, F], [55, 43, G], [55.5, 43, G], [56, 45, AM], [56.5, 47, G]].forEach(([t, b, ch], i) => {
    kick(t, 1); tom(t, 74 + i * 9, 0.85); clap(t, 0.35 + i * 0.13); braam(t, 0.4, b - 12, 0.35 + i * 0.09); pad(t, 0.47, ch, 1.2 + i * 0.12, 1300 + i * 500, 0.02);
    for (let k = 0; k < 2; k++) bass(t + k * 0.25, 0.2, b - 12, 0.9);
  });
  for (let i = 0; i < 24; i++) snare(54 + i * 0.125, 0.12 + (i / 24) ** 1.6 * 0.75);
  riser(55, 2, 1.25);

  impact(57, 0.9); pad(57, 1.45, [41, 53, 60, 65, 69], 1.2, 1500, 0.02);
  for (let n = 1; n <= 37; n++) { let lo = 0, hi = 1; for (let i = 0; i < 24; i++) { const k = (lo + hi) / 2, e = k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2; if (e < n / 37) lo = k; else hi = k; } tick(57 + (0.1 + 1.2 * lo) / 1.0667, 3200 - n * 34, 0.95, n % 2 ? 0.3 : -0.3); }
  [57.5, 58].forEach(t => kick(t, 0.8)); whoosh(57.9, 0.58, 1.2);
  impact(58.5, 1.05); clap(58.5, 1.1); [48, 60, 64, 67, 72, 76].forEach(n => piano(58.5, n, 0.8, 2)); pad(58.5, 1.45, C, 1.7, 3600, 0.01); choir(58.5, 1.2, [60, 67, 72, 76], 0.6, "a", 0.04);
  bell(58.76, 91, 1.1, 0.7); bell(58.9, 96, 1.3, 1.4);
  [59.25, 59.5, 59.625, 59.75, 59.875].forEach((t, i) => snare(t, 0.5 + i * 0.1)); kick(59, 0.8);

  const PROG = [[F, 29], [G, 31], [EM, 28], [AM, 33]];
  const HOOK = [72, 0, 72, 74, 76, 0, 79, 76, 0, 74, 72, 74, 76, 0, 71, 0, 71, 72, 74, 0, 76, 72, 69, 0];
  const groove = (from, to, shift = 0, g = 1) => {
    for (let t = from; t < to - 0.01; t += 1.5) {
      const [ch, b] = PROG[(Math.round((t - 60) / 1.5) + shift) % 4], len = Math.min(1.5, to - t);
      pad(t, len, ch.concat(ch[2] + 12), 1.35 * g, 2800, 0.02);
      run(t, t + len, ch.map(n => n + 12), 0.62 * g);
      for (let k = 0; k * 0.25 < len - 0.01; k++) bass(t + k * 0.25, 0.21, b + (k % 4 === 3 ? 12 : 0), (k % 2 ? 1 : 0.7) * g);
    }
    beat(from, to, { hats: 0.9 * g });
  };
  const lead = (from, count, start, g, v) => {
    for (let i = 0; i < count; i++) { const n = HOOK[(start + i) % HOOK.length]; if (!n) continue; const t = from + i * 0.25, hold = HOOK[(start + i + 1) % HOOK.length] ? 0.23 : 0.44; if (v) sing(t, hold, n, g, v[i % v.length], n - 1); else { pluck(t, n, g * 1.5, hold * 1.3, 0, 7600); bell(t, n + 12, g * 0.35, 0.4); } }
  };

  crash(60, 0.8); whoosh(60, 0.5, 0.7, true, 0.5); groove(60, 63); lead(60, 12, 0, 0.62, "aoaea");
  for (let i = 0; i < 70; i++) at(60 + rand() * 2.9, t => { const a = gain(0, filter("highpass", 2500, 0.7, pan(rand() * 1.6 - 0.8, fx))); env(a.gain, t, 0.0005, 0.04 + rand() * 0.08, 0.004); hiss(t, 0.02, a); });

  crash(63, 0.6); groove(63, 63.75, 2); lead(63, 3, 12, 0.8);
  glide(63.72, 0.3, 52, 22, 1.3, "sawtooth"); whoosh(63.72, 0.28, 0.8, false);
  pop(63.98, 240, 620, 0.9, 0.12); pop(64.31, 900, 330, 0.9, 0.09); pop(64.36, 420, 1150, 0.8, 0.08);
  [64.4, 64.47].forEach((t, i) => tick(t, 2400 + i * 500, 1, i ? 0.6 : -0.1)); bell(64.46, 96, 0.45, 0.4);
  wood(64.89, 1250, 0.6, 0.4); wood(65.08, 1600, 0.6, 0.5); bell(65.1, 100, 0.35, 0.5);
  at(65.24, t => { const a = gain(0, room), f1 = filter("bandpass", 900, 5, a), f2 = filter("bandpass", 2300, 6, gain(0.6, a)); env(a.gain, t, 0.05, 0.75, 0.28); const s = gain(0.5); s.connect(f1); s.connect(f2); const o = osc("sawtooth", 560, t, t + 0.4, s); o.frequency.linearRampToValueAtTime(860, t + 0.12); o.frequency.linearRampToValueAtTime(520, t + 0.36); f1.frequency.setValueAtTime(600, t); f1.frequency.linearRampToValueAtTime(1500, t + 0.14); f1.frequency.linearRampToValueAtTime(650, t + 0.36); });
  [65.5, 65.625, 65.75, 65.875].forEach((t, i) => { snare(t, 0.45 + i * 0.15); tom(t, 150 - i * 22, 0.5); }); whoosh(65.45, 0.53, 1);

  crash(66, 0.8); groove(66, 69);
  const SAY = [[74], [72, 74, 71], [69, 72, 76], [72, 76, 79], [81, 79, 81]];
  cues.forEach((at, i) => { pop(66 + at, 380, 900, 0.55, 0.06); SAY[i].forEach((n, k) => { const t = 66 + at + k * 0.155; if (t < 68.95) sing(t, 0.15, n, 1.05, ["a", "eoi", "oea", "eui", "aaa"][i][k], n - 2); }); });

  crash(69, 0.7); groove(69, 72); lead(69, 2, 0, 0.7);
  for (let i = 0; i < 11; i++) {
    for (let k = 0; k < 4; k++) at(69 + (0.72 + i * 0.055 + k * 0.1 + 0.05) / 1.0333, t => { const a = gain(0, filter("bandpass", 2100 + rand() * 1500, 1.6, pan(i / 5 - 1, fx))); env(a.gain, t, 0.001, 0.4, 0.016); hiss(t, 0.04, a); wood(t, 420 + rand() * 160, 0.28, i / 5 - 1); });
    koto(69 + (0.72 + i * 0.055 + 0.4) / 1.0333, [69, 72, 74, 76, 79, 81, 84, 86, 88, 91, 93][i], 0.8, i / 5 - 1);
  }
  lead(70.75, 5, 7, 0.75); riser(71, 1, 0.6);

  boom(72, 0.6, 1.4);
  [[72, [38, 53, 57, 60], 69], [72.5, [], 72], [73, [43, 55, 59, 65], 74], [73.5, [], 76]].forEach(([t, ch, top]) => { ch.forEach((n, k) => piano(t + k * 0.012, n, 0.75, 2.2, k * 0.2 - 0.3)); piano(t, top, 1, 1.9); });
  pad(72, 1, DM, 1.3, 1300, 0.2); pad(73, 1, G, 1.6, 2100, 0.2); choir(72.5, 1.45, [62, 65, 69], 0.5, "u", 0.5); riser(73, 1, 1);

  impact(74, 1.05); groove(74, 76, 3 - Math.round(14 / 1.5) % 4 + 4, 0);
  beat(74, 76, { hats: 1 });
  [[74, F, 29], [75, G, 31]].forEach(([t, ch, b]) => { pad(t, 1, ch.concat(ch[2] + 12), 1.6, 3400, 0.02); run(t, t + 1, ch.map(n => n + 12), 0.7); for (let k = 0; k < 4; k++) bass(t + k * 0.25, 0.21, b, k % 2 ? 1 : 0.7); });
  [72, 74, 76, 79, 81, 84, 88].forEach((n, i) => bell(74 + i * 0.03, n, 0.75, 1.1)); [84, 83, 79, 81, 84].forEach((n, i) => bell(74.35 + i * 0.125, n, 0.8, 0.9));
  choir(74, 1.95, [60, 65, 69, 72, 76], 0.85, "a", 0.05); lead(75, 4, 4, 0.8);

  crash(76, 0.7); beat(76, 78.5, { hats: 1 });
  [[76, AM, 33], [76.5, G, 31], [77, F, 29], [77.5, G, 31], [78, G, 31]].forEach(([t, ch, b], i) => { pad(t, 0.49, ch.concat(ch[1] + 12), 1.5 + i * 0.1, 2200 + i * 700, 0.01); run(t, t + 0.5, ch.map(n => n + 12), 0.8); bass(t, 0.22, b, 1); bass(t + 0.25, 0.22, b + 12, 1); });
  for (let i = 0; i < 20; i++) snare(76 + i * 0.125, 0.12 + (i / 20) ** 1.7 * 0.8);
  [76, 79, 81, 83, 84].forEach((n, i) => { pluck(76 + i * 0.5, n, 1.9, 0.5, 0, 8000); sing(76 + i * 0.5, 0.45, n - 12, 0.6, "a"); }); riser(76.5, 2, 1.4);

  impact(78.5, 1.4); crash(78.5, 1, 2.4); clap(78.5, 1.1);
  [24, 36, 48, 55, 60, 64, 67, 72, 76].forEach(n => piano(78.5, n, 0.8, 4.2)); pad(78.5, 2.6, [36, 48, 55, 60, 64, 67, 72, 79], 1.75, 4200, 0.01); choir(78.5, 2.5, [60, 64, 67, 72, 76], 1.05, "a", 0.04); bass(78.5, 1.8, 24, 1.1);
  [[78.5, 76], [79, 79], [79.5, 84]].forEach(([t, n], i) => { pluck(t, n, 2, 0.9, 0, 8000); bell(t, n, 1, 1.8); if (i) { kick(t, 0.9); clap(t, 0.5); } });
  kick(80, 0.9); whoosh(80.25, 0.95, 1.7);
  boom(81.2, 0.7, 2); pad(81.2, 2.2, [48, 55, 64, 71, 74], 0.7, 1200, 0.3); [[81.3, 79], [81.55, 84], [81.8, 88]].forEach(([t, n]) => { piano(t, n, 0.6, 2.6); bell(t, n, 0.5, 2); });
  out.gain.setValueAtTime(0.64, 83);
  out.gain.linearRampToValueAtTime(0, 84.9);

  queue.sort((a, b) => a[0] - b[0]);
  const feed = until => { playing = true; while (queue.length && queue[0][0] < until) queue.shift()[1](); };
  for (let t = 0.5; t < SCORE_S; t += 0.5) ac.suspend(t).then(() => { feed(t + 0.75); ac.resume(); });
  feed(0.75);
  return ac.startRendering();
}
