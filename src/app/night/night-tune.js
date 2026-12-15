const CACHE = "project-night", URL_ = "/night/dance-track", HOP = 50, BEAT = 60 / 126;
export const TUNE = 14.7;

const PRINT = "eaqYmZmZqYmqpjI4eZmZmZmpqniqliBFeZmqqqmZqXqrhCBneZmpmqmrqmmphCBniqmZmYmamYq5dBGHiaqZmZmqqImZUxRnmqqaqoial4qpYxRomZqqqpqqp5qoUgVoqpmZiZqZl6qoQgeImqqZmZm6l5qXQBZ4mZqqqZmaeKqmMTZ4iaqaqpqqeKqWMkWJiZmImJmqaaqFM5uqd5mJiZq5eZl0IGaaqpiaqKmZeqmEEGaJmaqqmaq4ial0M3eJmpiZmZmYiqliFGiaqpiZiaummqhTBXaJqpqqmaqWmqhDFmaJmqqqmammmphCB3iqmZmYmZqIq5dCJ4maqpmZmqqImYUxRmmqqaqoiap5qpZCRmmZmqqZmql5mYUwZ2iamZmJmqp7zKZDibzMu7u6qDEQAAEjm83c7u3cuGQ0FTM2qr3d3d3MtzMjIgA4q83N3d3ctzACAQAIiqu7u7u7zLi7qEIHeJqqmqqZqZebmHdmi5mZqYiId2d3iYeIiZqqqqqYdlIYu7upd3dqqpmJhkEIq6mYZnZbqqmamahnh3domamamYiHZ3d3h4d4iZmamZiJmZmYh3d3ZmeamImXZTq6mZqYdmaqmYiIdjJomIebqqmpiJmHd3d4h3d3mpq6mZmGZUSZqYmXdme5mamIUkeZqpqWZmipiZmYh4aHeIiZqZmYiHh2ZnmZeGeImYqZmZmJiId3d2aap3mYiIl3eaqpmIdmZpqZiHdkeZiHdniqqZqZmJh2ZmiId3eqmZqZiZh2UnqZmZmHZZmImZmahomqqpdmVrqpmHVlZmh3dnm6qqmYmYZ3d3h3d3eZmaqYmZmqqYd3d2ZmaKiIh2VpqqmYmHZWaZmJiIiImIiqqJmZmYiHd2d3iIh3d4maqrmqhgAGuamZmXZWeqiZmYqHipmZiImGmpqrp0QzmYl4iJh3iXiZiZq4iZmZmZqZqZh3d4iIiIh3dmd3upiZhmWZh3mamXd3ead3ecmHeqmIeVZXZ3mZi7qYiYqoW3mIhzQQDLmZqZqpmlVniHlUfLmZiImZmHd3mXmaq5h3iImHh0V4iIiIm6mYhniZp3h4iZdXu5mZdZhVlVV4dKuZy6h2aJmZp3d3h3iIuoiHeJh4hVVnq7u7ypmIZpial3dnUyCcypiIeaqqZ3iIWHVZuqqpmqmJeHdneJmadmaZmZiZRWeIiYiLqphleoeKeIeImaubqZh2KmWZVmqpmDR8uqh3ipmniYd4iHisqYh4mYiVVWd1h2i7mIh2iaq4iIiHh1i7qZl0VFiWiYmpqFbLqGVnmaqHd3d3maq6mHeZmHlkVoh4iImpmYdXh7t3eImHVFqqmahoeapmeaqZeIqpdlRZqahmZpp4mquph5upiJmZmGRXE5uYh3VomamZqYh2VIqpmIeJhaiZiHZ2RqqZmYiId5mJmYmJh5mIiHh3eId4iYiZmamYiHeIeJd4mYZ2";

export function trace(list, rate) {
  const step = Math.round(rate / HOP), n = Math.floor(list[0].length / step), low = new Float32Array(n), mid = new Float32Array(n), high = new Float32Array(n), ka = 1 - Math.exp(-2 * Math.PI * 140 / rate), kb = 1 - Math.exp(-2 * Math.PI * 2200 / rate), a = list[0], b = list[1] || a;
  let l1 = 0, l2 = 0, h1 = 0;
  for (let i = 0; i < n; i++) {
    let e0 = 0, e1 = 0, e2 = 0;
    for (let j = i * step, end = j + step; j < end; j++) {
      const x = (a[j] + b[j]) * .5;
      l1 += (x - l1) * ka;
      l2 += (l1 - l2) * ka;
      h1 += (x - h1) * kb;
      e0 += l2 * l2;
      e1 += (h1 - l1) ** 2;
      e2 += (x - h1) ** 2;
    }
    low[i] = e0;
    mid[i] = e1;
    high[i] = e2;
  }
  return [low, mid, high].map(v => {
    const s = v.map(x => Math.log(x / step + 1e-7)), out = new Float32Array(n), w = HOP / 2;
    let sum = 0;
    for (let i = 0; i < Math.min(w, n); i++) sum += s[i];
    for (let i = 0; i < n; i++) {
      if (i + w < n) sum += s[i + w];
      if (i - w - 1 >= 0) sum -= s[i - w - 1];
      out[i] = s[i] - sum / (Math.min(n - 1, i + w) - Math.max(0, i - w) + 1);
    }
    return out;
  });
}

export const pack = (bands, from, count) => {
  const bytes = [];
  for (const v of bands) for (let i = 0; i < count; i += 2) bytes.push([0, 1].reduce((s, k) => s * 16 + Math.max(0, Math.min(15, Math.round((v[from + i + k] || 0) * 2.6 + 8))), 0));
  return btoa(String.fromCharCode(...bytes));
};

export function find(bands, print) {
  const raw = atob(print), count = raw.length / 3 * 2, n = bands[0].length;
  const want = [0, 1, 2].map(b => Float32Array.from({ length: count }, (_, i) => { const c = raw.charCodeAt(b * count / 2 + (i >> 1)); return (i % 2 ? c % 16 : c >> 4) - 8; }));
  if (n <= count) return { at: 0, like: 0 };
  const norm = want.map(w => Math.sqrt(w.reduce((s, x) => s + x * x, 0)) || 1), score = new Float32Array(n - count);
  for (let o = 0; o < score.length; o++) {
    for (let b = 0; b < 3; b++) {
      const v = bands[b], w = want[b];
      let dot = 0, own = 1e-6;
      for (let i = 0; i < count; i++) { const x = v[o + i]; dot += x * w[i]; own += x * x; }
      score[o] += dot / Math.sqrt(own) / norm[b] / 3;
    }
  }
  let k = 0;
  for (let o = 1; o < score.length; o++) if (score[o] > score[k]) k = o;
  const l = score[k - 1] ?? score[k], r = score[k + 1] ?? score[k], bend = l - 2 * score[k] + r;
  return { at: (k + (bend < 0 ? Math.max(-.5, Math.min(.5, .5 * (l - r) / bend)) : 0)) / HOP, like: score[k] };
}

function wave(list, rate, from, count) {
  const out = new DataView(new ArrayBuffer(44 + count * 4)), text = (at, s) => [...s].forEach((c, i) => out.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  out.setUint32(4, 36 + count * 4, true);
  text(8, "WAVEfmt ");
  [[16, 16, 4], [20, 1, 2], [22, 2, 2], [24, rate, 4], [28, rate * 4, 4], [32, 4, 2], [34, 16, 2]].forEach(([at, v, size]) => size === 4 ? out.setUint32(at, v, true) : out.setUint16(at, v, true));
  text(36, "data");
  out.setUint32(40, count * 4, true);
  for (let i = 0; i < count; i++) for (let c = 0; c < 2; c++) out.setInt16(44 + i * 4 + c * 2, Math.max(-1, Math.min(1, (list[c] || list[0])[from + i] || 0)) * 32767, true);
  return out.buffer;
}

function groove(ac, out, t0) {
  const len = Math.ceil(ac.sampleRate * .3), noise = ac.createBuffer(1, len, ac.sampleRate), d = noise.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  const made = [];
  const hit = (t, dur, gain, type, f0, f1, cut) => {
    const g = ac.createGain(), s = type === "noise" ? ac.createBufferSource() : ac.createOscillator(), f = ac.createBiquadFilter();
    if (type === "noise") s.buffer = noise;
    else { s.type = type; s.frequency.setValueAtTime(f0, t); s.frequency.exponentialRampToValueAtTime(f1, t + dur * .6); }
    f.type = cut > 0 ? "lowpass" : "highpass";
    f.frequency.value = Math.abs(cut);
    g.gain.setValueAtTime(.0001, t);
    g.gain.linearRampToValueAtTime(gain, t + .004);
    g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    s.connect(f).connect(g).connect(out);
    s.start(t);
    s.stop(t + dur + .02);
    made.push(s);
  };
  const note = n => 55 * 2 ** (n / 12), bass = [0, 0, 12, 0, 3, 0, 10, 7, 5, 5, 17, 5, 3, 3, 15, 10], chords = [[24, 27, 31], [29, 32, 36]];
  for (let i = 0; i * BEAT < TUNE - .4; i++) {
    const t = t0 + i * BEAT, bar = Math.floor(i / 4) % 2;
    hit(t, .24, .85, "sine", 150, 44, 900);
    if (i % 2) hit(t, .16, .32, "noise", 0, 0, -1500);
    hit(t + BEAT / 2, .06, .2, "noise", 0, 0, -7000);
    for (let k = 0; k < 2; k++) { const f = note(bass[(i * 2 + k) % 16]); hit(t + k * BEAT / 2, .2, .3, "sawtooth", f, f, 620); }
    if (i % 4 !== 1) chords[bar].forEach(n => hit(t + BEAT / 2, .14, .07, "square", note(n), note(n), 2400));
  }
  return { stop: at => made.forEach(s => { try { s.stop(at); } catch (_) { } }) };
}

export function tune() {
  let ac = null, loud = null, gain = null, meter = null, bins = null, node = null, t0 = 0, sound = null, name = "", level = 0, peak = .3;
  const open = () => {
    if (!ac) {
      ac = new window.AudioContext();
      loud = ac.createGain();
      gain = ac.createGain();
      meter = ac.createAnalyser();
      meter.fftSize = 1024;
      meter.smoothingTimeConstant = .2;
      bins = new Float32Array(meter.fftSize);
      gain.connect(loud).connect(ac.destination);
      const low = ac.createBiquadFilter();
      low.type = "lowpass";
      low.frequency.value = 130;
      gain.connect(low).connect(meter);
    }
    if (ac.state === "suspended") ac.resume().catch(() => { });
    return ac;
  };
  const restore = async () => {
    try {
      const hit = await window.caches?.match(URL_);
      if (!hit) return;
      name = decodeURIComponent(hit.headers.get("x-name") || "");
      sound = await hit.arrayBuffer();
    } catch (_) { sound = null; }
  };
  const ready = restore();
  return {
    get name() { return sound ? name : ""; },
    get playing() { return !!node; },
    get time() { return node && ac.state === "running" ? ac.currentTime - t0 - (ac.outputLatency || 0) : null; },
    async take(file) {
      try {
        const all = await open().decodeAudioData(await file.arrayBuffer()), list = Array.from({ length: Math.min(2, all.numberOfChannels) }, (_, i) => all.getChannelData(i));
        const { at } = find(trace(list, all.sampleRate), PRINT), from = Math.round(at * all.sampleRate), count = Math.min(all.length - from, Math.round(TUNE * all.sampleRate));
        sound = wave(list, all.sampleRate, from, count);
        name = file.name.replace(/\.[^.]+$/, "").replace(/[_\s]+/g, " ").trim();
        const box = await window.caches?.open(CACHE);
        await box?.put(URL_, new window.Response(sound, { headers: { "content-type": "audio/wav", "x-name": encodeURIComponent(name) } }));
        return true;
      } catch (_) {
        return false;
      }
    },
    async play(volume) {
      await ready;
      open();
      const own = sound && await ac.decodeAudioData(sound.slice(0)).catch(() => null), start = ac.currentTime + .03;
      node?.stop();
      gain.gain.cancelScheduledValues(0);
      loud.gain.value = volume;
      gain.gain.setValueAtTime(own ? 1 : .5, start);
      gain.gain.setValueAtTime(own ? 1 : .5, start + TUNE - 1.3);
      gain.gain.linearRampToValueAtTime(0, start + TUNE - .05);
      t0 = start;
      peak = .12;
      if (own) {
        node = ac.createBufferSource();
        node.buffer = own;
        node.connect(gain);
        node.start(start);
      } else node = groove(ac, gain, start);
    },
    volume(v) { if (loud) loud.gain.setTargetAtTime(v, ac.currentTime, .03); },
    stop(fade = .4) {
      if (!node) return;
      const was = node, now = ac.currentTime;
      node = null;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(0, now, fade / 4);
      was.stop(now + fade);
    },
    beat(dt) {
      if (!node) return null;
      meter.getFloatTimeDomainData(bins);
      const v = Math.sqrt(bins.reduce((s, x) => s + x * x, 0) / bins.length);
      peak = Math.max(v, peak * Math.exp(-dt * .25), .02);
      level += (Math.max(0, v / peak * 1.35 - .35) - level) * (1 - Math.exp(-dt * 30));
      return Math.min(1, level);
    },
    dispose() { node?.stop(); node = null; ac?.close().catch(() => { }); },
  };
}

export function starTune() {
  const key = "/night/star-track";
  let ac = null, loud = null, gain = null, meter = null, bins = null, node = null, t0 = 0, sound = null, name = "", level = 0, peak = .3;
  const open = () => {
    if (!ac) {
      ac = new window.AudioContext();
      loud = ac.createGain();
      gain = ac.createGain();
      meter = ac.createAnalyser();
      meter.fftSize = 1024;
      meter.smoothingTimeConstant = .2;
      bins = new Float32Array(meter.fftSize);
      gain.connect(loud).connect(ac.destination);
      const low = ac.createBiquadFilter();
      low.type = "lowpass";
      low.frequency.value = 130;
      gain.connect(low).connect(meter);
    }
    if (ac.state === "suspended") ac.resume().catch(() => { });
    return ac;
  };
  const restore = async () => {
    try {
      const hit = await window.caches?.match(key);
      if (!hit) return;
      name = decodeURIComponent(hit.headers.get("x-name") || "");
      sound = await hit.arrayBuffer();
    } catch (_) { sound = null; }
  };
  const ready = restore();
  return {
    ready,
    get has() { return !!sound; },
    get name() { return sound ? name : ""; },
    get playing() { return !!node; },
    get time() { return node && ac.state === "running" ? ac.currentTime - t0 - (ac.outputLatency || 0) : null; },
    async take(file) {
      try {
        const raw = await file.arrayBuffer();
        await open().decodeAudioData(raw.slice(0));
        sound = raw;
        name = file.name.replace(/\.[^.]+$/, "").replace(/[_\s]+/g, " ").trim();
        const box = await window.caches?.open(CACHE);
        await box?.put(key, new window.Response(sound, { headers: { "content-type": file.type || "application/octet-stream", "x-name": encodeURIComponent(name) } }));
        return true;
      } catch (_) {
        return false;
      }
    },
    async play(volume) {
      await ready;
      if (!sound) return false;
      open();
      const own = await ac.decodeAudioData(sound.slice(0)).catch(() => null);
      if (!own) return false;
      const start = ac.currentTime + .03;
      node?.stop();
      gain.gain.cancelScheduledValues(0);
      loud.gain.value = volume;
      gain.gain.setValueAtTime(1, start);
      t0 = start;
      peak = .12;
      node = ac.createBufferSource();
      node.buffer = own;
      node.connect(gain);
      node.start(start);
      return true;
    },
    volume(v) { if (loud) loud.gain.setTargetAtTime(v, ac.currentTime, .03); },
    stop(fade = .4) {
      if (!node) return;
      const was = node, now = ac.currentTime;
      node = null;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(0, now, fade / 4);
      was.stop(now + fade);
    },
    beat(dt) {
      if (!node) return null;
      meter.getFloatTimeDomainData(bins);
      const v = Math.sqrt(bins.reduce((s, x) => s + x * x, 0) / bins.length);
      peak = Math.max(v, peak * Math.exp(-dt * .25), .02);
      level += (Math.max(0, v / peak * 1.35 - .35) - level) * (1 - Math.exp(-dt * 30));
      return Math.min(1, level);
    },
    dispose() { node?.stop(); node = null; ac?.close().catch(() => { }); },
  };
}
