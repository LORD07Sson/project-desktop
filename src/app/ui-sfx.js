import { sfxOn, currentMotion } from "./ui-prefs.js";
import { moveIcon } from "./icon-moves.js";

let ctx = null;
let noiseBuf = null;
let lastPlayAt = 0;

function audio() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!ctx) ctx = new AC();
  if (ctx.state === "suspended") ctx.resume().catch(() => {});
  return ctx;
}

function getNoise(ac) {
  if (noiseBuf && noiseBuf.sampleRate === ac.sampleRate) return noiseBuf;
  const len = Math.floor(ac.sampleRate * 0.45);
  const buf = ac.createBuffer(1, len, ac.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  noiseBuf = buf;
  return buf;
}

function tone(ac, { type = "sine", f0, f1 = f0, t = 0, dur = 0.14, gain = 0.12, attack = 0.004 } = {}) {
  const now = ac.currentTime + t;
  const osc = ac.createOscillator();
  const g = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(f0, now);
  if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), now + dur);
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(gain, now + attack);
  g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  osc.connect(g);
  g.connect(ac.destination);
  osc.start(now);
  osc.stop(now + dur + 0.02);
}

function burst(ac, { filter = "bandpass", freq = 1800, freqEnd = freq, q = 2, t = 0, dur = 0.07, gain = 0.1 } = {}) {
  const now = ac.currentTime + t;
  const src = ac.createBufferSource();
  src.buffer = getNoise(ac);
  const flt = ac.createBiquadFilter();
  flt.type = filter;
  flt.frequency.setValueAtTime(freq, now);
  if (freqEnd !== freq) flt.frequency.exponentialRampToValueAtTime(Math.max(60, freqEnd), now + dur);
  flt.Q.setValueAtTime(q, now);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0001, now);
  g.gain.linearRampToValueAtTime(gain, now + 0.003);
  g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
  src.connect(flt);
  flt.connect(g);
  g.connect(ac.destination);
  src.start(now);
  src.stop(now + dur + 0.02);
}

const SYNTH = {
  scare(ac, v) {
    tone(ac, { type: "sawtooth", f0: 196, f1: 58, dur: 0.42, gain: 0.05 * v, attack: 0.02 });
    tone(ac, { type: "square", f0: 311, f1: 92, t: 0.03, dur: 0.3, gain: 0.022 * v });
    burst(ac, { filter: "lowpass", freq: 1400, freqEnd: 260, q: 0.8, dur: 0.4, gain: 0.09 * v });
  },
  bell(ac, v) {
    tone(ac, { type: "sine", f0: 1046, dur: 0.34, gain: 0.11 * v });
    tone(ac, { type: "sine", f0: 2093, dur: 0.24, gain: 0.055 * v });
    tone(ac, { type: "triangle", f0: 3136, dur: 0.14, gain: 0.028 * v });
  },
  camera(ac, v) {
    burst(ac, { filter: "highpass", freq: 2400, dur: 0.032, gain: 0.15 * v });
    tone(ac, { type: "triangle", f0: 260, f1: 90, t: 0.012, dur: 0.045, gain: 0.1 * v });
    burst(ac, { filter: "bandpass", freq: 3800, q: 3, t: 0.045, dur: 0.028, gain: 0.09 * v });
  },
  lock(ac, v) {
    tone(ac, { type: "triangle", f0: 1480, f1: 1120, dur: 0.035, gain: 0.1 * v });
    tone(ac, { type: "square", f0: 760, f1: 520, t: 0.05, dur: 0.045, gain: 0.055 * v });
    burst(ac, { filter: "bandpass", freq: 3200, q: 4, t: 0.05, dur: 0.025, gain: 0.07 * v });
  },
  bulb(ac, v) {
    burst(ac, { filter: "highpass", freq: 2800, dur: 0.018, gain: 0.09 * v });
    tone(ac, { type: "sine", f0: 520, f1: 880, t: 0.015, dur: 0.18, gain: 0.1 * v });
    tone(ac, { type: "sine", f0: 1040, f1: 1320, t: 0.02, dur: 0.15, gain: 0.045 * v });
  },
  rocket(ac, v) {
    burst(ac, { filter: "bandpass", freq: 420, freqEnd: 2600, q: 1.4, dur: 0.28, gain: 0.13 * v });
    tone(ac, { type: "sawtooth", f0: 130, f1: 420, dur: 0.24, gain: 0.045 * v });
  },
  drum(ac, v) {
    tone(ac, { type: "sine", f0: 190, f1: 72, dur: 0.09, gain: 0.15 * v });
    burst(ac, { filter: "bandpass", freq: 1700, q: 1.5, dur: 0.055, gain: 0.11 * v });
    tone(ac, { type: "sine", f0: 230, f1: 95, t: 0.095, dur: 0.09, gain: 0.14 * v });
    burst(ac, { filter: "bandpass", freq: 2100, q: 1.5, t: 0.095, dur: 0.06, gain: 0.1 * v });
  },
  gift(ac, v) {
    tone(ac, { type: "sine", f0: 360, f1: 680, dur: 0.065, gain: 0.1 * v });
    tone(ac, { type: "triangle", f0: 784, t: 0.055, dur: 0.11, gain: 0.085 * v });
    tone(ac, { type: "triangle", f0: 1046, t: 0.105, dur: 0.16, gain: 0.09 * v });
  },
  keyboard(ac, v) {
    burst(ac, { filter: "bandpass", freq: 2600, q: 2.2, dur: 0.022, gain: 0.12 * v });
    tone(ac, { type: "triangle", f0: 420, f1: 180, dur: 0.03, gain: 0.09 * v });
    burst(ac, { filter: "bandpass", freq: 3100, q: 2.4, t: 0.048, dur: 0.02, gain: 0.085 * v });
  },
  key(ac, v) {
    tone(ac, { type: "sine", f0: 2637, dur: 0.09, gain: 0.065 * v });
    tone(ac, { type: "sine", f0: 3520, t: 0.03, dur: 0.1, gain: 0.055 * v });
    tone(ac, { type: "sine", f0: 4186, t: 0.065, dur: 0.12, gain: 0.045 * v });
  },
  envelope(ac, v) {
    burst(ac, { filter: "bandpass", freq: 900, freqEnd: 2400, q: 1.6, dur: 0.12, gain: 0.095 * v });
    tone(ac, { type: "sine", f0: 540, f1: 720, t: 0.03, dur: 0.09, gain: 0.065 * v });
  },
  guitar(ac, v) {
    [329.6, 415.3, 493.9, 659.3].forEach((f, idx) => {
      tone(ac, { type: "triangle", f0: f, t: idx * 0.022, dur: 0.28, gain: 0.065 * v });
    });
  },
  cart(ac, v) {
    tone(ac, { type: "sine", f0: 880, dur: 0.075, gain: 0.09 * v });
    tone(ac, { type: "sine", f0: 1318, t: 0.065, dur: 0.14, gain: 0.095 * v });
  },
  stapler(ac, v) {
    burst(ac, { filter: "highpass", freq: 2100, dur: 0.024, gain: 0.14 * v });
    tone(ac, { type: "square", f0: 320, f1: 120, dur: 0.035, gain: 0.07 * v });
    burst(ac, { filter: "bandpass", freq: 4200, q: 3, t: 0.02, dur: 0.022, gain: 0.08 * v });
  },
  door(ac, v) {
    tone(ac, { type: "sine", f0: 215, f1: 110, dur: 0.065, gain: 0.15 * v });
    tone(ac, { type: "sine", f0: 255, f1: 125, t: 0.11, dur: 0.07, gain: 0.14 * v });
  },
  balloon(ac, v) {
    tone(ac, { type: "sine", f0: 440, f1: 740, dur: 0.08, gain: 0.09 * v });
    tone(ac, { type: "sine", f0: 680, f1: 220, t: 0.075, dur: 0.05, gain: 0.1 * v });
    burst(ac, { filter: "bandpass", freq: 1400, q: 1.2, t: 0.08, dur: 0.03, gain: 0.09 * v });
  },
  coin(ac, v) {
    tone(ac, { type: "sine", f0: 1975, dur: 0.085, gain: 0.085 * v });
    tone(ac, { type: "sine", f0: 2637, t: 0.07, dur: 0.22, gain: 0.095 * v });
  },
  notebook(ac, v) {
    burst(ac, { filter: "bandpass", freq: 1600, freqEnd: 3200, q: 1.8, dur: 0.095, gain: 0.09 * v });
    burst(ac, { filter: "bandpass", freq: 2200, freqEnd: 1100, q: 1.8, t: 0.06, dur: 0.08, gain: 0.065 * v });
  },
  hammer(ac, v) {
    tone(ac, { type: "triangle", f0: 175, f1: 68, dur: 0.085, gain: 0.16 * v });
    tone(ac, { type: "sine", f0: 920, f1: 640, dur: 0.055, gain: 0.07 * v });
  },
  mic(ac, v) {
    tone(ac, { type: "sine", f0: 587, dur: 0.1, gain: 0.09 * v });
    tone(ac, { type: "sine", f0: 880, t: 0.07, dur: 0.19, gain: 0.095 * v });
  },
  plane(ac, v) {
    burst(ac, { filter: "bandpass", freq: 650, freqEnd: 1950, q: 2.2, dur: 0.16, gain: 0.1 * v });
    burst(ac, { filter: "bandpass", freq: 1950, freqEnd: 520, q: 2.2, t: 0.12, dur: 0.18, gain: 0.08 * v });
  },
  dice(ac, v) {
    [0, 0.038, 0.078, 0.125].forEach((t, i) => {
      tone(ac, { type: "triangle", f0: 520 + i * 110, f1: 240, t, dur: 0.028, gain: (0.09 - i * 0.012) * v });
      burst(ac, { filter: "bandpass", freq: 2400 + i * 350, q: 3, t, dur: 0.018, gain: 0.06 * v });
    });
  },
  umbrella(ac, v) {
    burst(ac, { filter: "bandpass", freq: 700, freqEnd: 1800, q: 1.3, dur: 0.11, gain: 0.11 * v });
    tone(ac, { type: "sine", f0: 260, f1: 480, dur: 0.09, gain: 0.08 * v });
  },
  gamepad(ac, v) {
    [523.2, 659.3, 784, 1046.5].forEach((f, idx) => {
      tone(ac, { type: "square", f0: f, t: idx * 0.042, dur: 0.065, gain: 0.045 * v });
    });
  },
  clock(ac, v) {
    tone(ac, { type: "sine", f0: 1850, f1: 1200, dur: 0.022, gain: 0.085 * v });
    tone(ac, { type: "sine", f0: 1420, f1: 980, t: 0.095, dur: 0.022, gain: 0.07 * v });
  },
  tune(ac, v) {
    burst(ac, { filter: "highpass", freq: 2600, dur: 0.02, gain: 0.1 * v });
    tone(ac, { type: "triangle", f0: 190, f1: 80, dur: 0.05, gain: 0.12 * v });
    burst(ac, { filter: "bandpass", freq: 5200, freqEnd: 1100, q: 0.7, t: 0.03, dur: 0.3, gain: 0.05 * v });
    tone(ac, { type: "sine", f0: 2400, f1: 620, t: 0.05, dur: 0.16, gain: 0.014 * v });
  },
  lamp(ac, v) {
    burst(ac, { filter: "bandpass", freq: 3400, q: 2, dur: 0.016, gain: 0.13 * v });
    tone(ac, { type: "triangle", f0: 240, f1: 110, t: 0.006, dur: 0.04, gain: 0.1 * v });
  },
  meow(ac, v) {
    tone(ac, { type: "triangle", f0: 560, f1: 940, dur: 0.16, gain: 0.06 * v, attack: 0.03 });
    tone(ac, { type: "triangle", f0: 940, f1: 480, t: 0.15, dur: 0.3, gain: 0.06 * v, attack: 0.02 });
    tone(ac, { type: "sine", f0: 1880, f1: 960, t: 0.15, dur: 0.22, gain: 0.018 * v, attack: 0.02 });
  },
  purr(ac, v) {
    for (let i = 0; i < 26; i++) {
      const k = Math.sin((i + 1) / 27 * Math.PI);
      burst(ac, { filter: "lowpass", freq: i < 14 ? 210 : 260, q: 3, t: i * 0.04, dur: 0.034, gain: 0.34 * v * k });
      tone(ac, { type: "sine", f0: i < 14 ? 56 : 64, f1: 44, t: i * 0.04, dur: 0.034, gain: 0.12 * v * k });
    }
  },
  nya(ac, v) {
    tone(ac, { type: "triangle", f0: 780, f1: 1240, dur: 0.11, gain: 0.05 * v, attack: 0.02 });
    tone(ac, { type: "triangle", f0: 1240, f1: 860, t: 0.1, dur: 0.22, gain: 0.05 * v, attack: 0.02 });
    tone(ac, { type: "sine", f0: 2480, f1: 1720, t: 0.1, dur: 0.16, gain: 0.014 * v, attack: 0.02 });
  },
  lick(ac, v) {
    burst(ac, { filter: "bandpass", freq: 900, freqEnd: 2100, q: 2.8, dur: 0.1, gain: 0.05 * v });
    burst(ac, { filter: "bandpass", freq: 2600, q: 3, t: 0.09, dur: 0.02, gain: 0.04 * v });
  },
  yawn(ac, v) {
    tone(ac, { type: "triangle", f0: 520, f1: 760, dur: 0.5, gain: 0.03 * v, attack: 0.2 });
    tone(ac, { type: "triangle", f0: 760, f1: 330, t: 0.46, dur: 0.7, gain: 0.03 * v, attack: 0.06 });
  },
  jingle(ac, v) {
    [2093, 3322, 4186].forEach((f, i) => tone(ac, { type: "sine", f0: f, t: i * 0.018, dur: 0.34 - i * 0.07, gain: 0.02 * v }));
    tone(ac, { type: "sine", f0: 2093, t: 0.13, dur: 0.3, gain: 0.014 * v });
  },
  chirp(ac, v) {
    [[0, 3100, 4300], [0.09, 4200, 3300], [0.24, 3300, 4600], [0.32, 4500, 3500], [0.4, 3500, 4700]].forEach(([t, f0, f1]) => tone(ac, { type: "sine", f0, f1, t, dur: 0.075, gain: 0.035 * v, attack: 0.012 }));
  },
  furin(ac, v) {
    [[2637, 1.5, 0.045], [5274, 0.9, 0.02], [7040, 0.5, 0.01]].forEach(([f, dur, g]) => { tone(ac, { type: "sine", f0: f, dur, gain: g * v, attack: 0.002 }); tone(ac, { type: "sine", f0: f * 1.004, t: 0.22, dur: dur * 0.8, gain: g * 0.6 * v, attack: 0.002 }); });
  },
  bubble(ac, v) {
    [0, 0.09, 0.15, 0.27, 0.34, 0.47, 0.6].forEach((t, i) => tone(ac, { type: "sine", f0: 190 + (i * 97) % 230, f1: 520 + (i * 61) % 300, t, dur: 0.08, gain: 0.075 * v, attack: 0.01 }));
  },
  rustle(ac, v) {
    [0, 0.07, 0.13, 0.22, 0.31].forEach((t, i) => burst(ac, { filter: "highpass", freq: 2400 + (i * 730) % 1900, q: 0.5, t, dur: 0.1, gain: 0.05 * v * (1 - i * 0.13) }));
  },
  teeth(ac, v) {
    [0, 0.2, 0.41, 0.61, 0.83].forEach((t, i) => { burst(ac, { filter: "bandpass", freq: 2100 + (i % 2) * 500, q: 5, t, dur: 0.03, gain: 0.16 * v }); tone(ac, { type: "triangle", f0: 640, f1: 380, t, dur: 0.04, gain: 0.05 * v }); });
  },
  boo(ac, v) {
    tone(ac, { type: "triangle", f0: 330, f1: 520, dur: 0.45, gain: 0.04 * v, attack: 0.12 });
    tone(ac, { type: "triangle", f0: 520, f1: 250, t: 0.4, dur: 0.8, gain: 0.045 * v, attack: 0.05 });
  },
  bite(ac, v) {
    burst(ac, { filter: "highpass", freq: 3400, freqEnd: 1500, q: 0.8, dur: 0.07, gain: 0.11 * v });
    [0.16, 0.3, 0.44].forEach(t => burst(ac, { filter: "bandpass", freq: 1500, q: 1.2, t, dur: 0.05, gain: 0.05 * v }));
  },
  snarl(ac, v) {
    burst(ac, { filter: "highpass", freq: 2600, freqEnd: 5200, q: 0.6, dur: 0.6, gain: 0.07 * v });
    tone(ac, { type: "sawtooth", f0: 190, f1: 120, dur: 0.4, gain: 0.016 * v, attack: 0.05 });
  },
  whoosh(ac, v) {
    burst(ac, { filter: "bandpass", freq: 420, freqEnd: 1900, q: 0.8, dur: 0.34, gain: 0.09 * v });
    burst(ac, { filter: "lowpass", freq: 300, t: 0.3, dur: 0.08, gain: 0.12 * v });
  },
  shing(ac, v) {
    burst(ac, { filter: "highpass", freq: 3200, freqEnd: 7800, q: 0.9, dur: 0.22, gain: 0.09 * v });
    [2780, 4190, 6240].forEach((f, i) => tone(ac, { type: "sine", f0: f, f1: f * 1.01, t: 0.03, dur: 0.7 - i * 0.14, gain: 0.022 * v }));
  },
  sheath(ac, v) {
    burst(ac, { filter: "bandpass", freq: 5200, freqEnd: 1800, q: 1.1, dur: 0.3, gain: 0.045 * v });
    burst(ac, { filter: "bandpass", freq: 1200, q: 2, t: 0.3, dur: 0.025, gain: 0.17 * v });
    tone(ac, { type: "triangle", f0: 210, f1: 120, t: 0.3, dur: 0.06, gain: 0.1 * v });
  },
  step(ac, v) {
    burst(ac, { filter: "lowpass", freq: 340, dur: 0.05, gain: 0.16 * v });
    burst(ac, { filter: "bandpass", freq: 1900, q: 1.6, t: 0.012, dur: 0.018, gain: 0.07 * v });
  },
  cloth(ac, v) {
    burst(ac, { filter: "bandpass", freq: 1300, freqEnd: 2400, q: 0.5, dur: 0.2, gain: 0.035 * v });
    burst(ac, { filter: "bandpass", freq: 2100, freqEnd: 1100, q: 0.5, t: 0.14, dur: 0.18, gain: 0.025 * v });
  },
  pulse(ac, v) {
    tone(ac, { type: "sine", f0: 62, f1: 44, dur: 0.14, gain: 0.3 * v });
    tone(ac, { type: "sine", f0: 56, f1: 40, t: 0.21, dur: 0.16, gain: 0.2 * v });
  },
  click(ac, v) {
    burst(ac, { filter: "bandpass", freq: 2600, q: 2, dur: 0.014, gain: 0.12 * v });
    tone(ac, { type: "triangle", f0: 320, f1: 180, t: 0.008, dur: 0.03, gain: 0.06 * v });
  },
  beep(ac, v) {
    tone(ac, { type: "sine", f0: 1318, dur: 0.12, gain: 0.05 * v });
    tone(ac, { type: "sine", f0: 1760, t: 0.14, dur: 0.16, gain: 0.05 * v });
  },
  clack(ac, v) {
    burst(ac, { filter: "bandpass", freq: 1500, q: 1.4, dur: 0.02, gain: 0.16 * v });
    tone(ac, { type: "triangle", f0: 150, f1: 70, t: 0.01, dur: 0.07, gain: 0.16 * v });
    burst(ac, { filter: "highpass", freq: 3600, t: 0.055, dur: 0.018, gain: 0.07 * v });
  },
  hiss(ac, v) {
    burst(ac, { filter: "bandpass", freq: 900 + Math.random() * 2600, freqEnd: 700 + Math.random() * 3000, q: 0.8, dur: 0.15, gain: 0.07 * v });
    tone(ac, { type: "sine", f0: 500 + Math.random() * 1800, f1: 400 + Math.random() * 1600, dur: 0.12, gain: 0.008 * v });
  },
  water(ac, v) {
    for (let i = 0; i < 9; i++) tone(ac, { type: "sine", f0: 620 + Math.random() * 500, f1: 1200 + Math.random() * 900, t: i * 0.085 + Math.random() * 0.04, dur: 0.06, gain: 0.035 * v });
    burst(ac, { filter: "bandpass", freq: 1900, freqEnd: 1200, q: 0.6, dur: 0.42, gain: 0.03 * v });
  },
  prick(ac, v) {
    tone(ac, { type: "square", f0: 1300, f1: 520, dur: 0.07, gain: 0.03 * v });
    burst(ac, { filter: "highpass", freq: 4200, dur: 0.02, gain: 0.08 * v });
  },
  page(ac, v) {
    burst(ac, { filter: "bandpass", freq: 2400, freqEnd: 5200, q: 0.7, dur: 0.11, gain: 0.07 * v });
    burst(ac, { filter: "lowpass", freq: 420, t: 0.08, dur: 0.05, gain: 0.09 * v });
  },
  sip(ac, v) {
    burst(ac, { filter: "bandpass", freq: 1100, freqEnd: 2700, q: 2.4, dur: 0.3, gain: 0.06 * v });
    tone(ac, { type: "sine", f0: 210, f1: 120, t: 0.34, dur: 0.09, gain: 0.07 * v });
  },
  trophy(ac, v) {
    [523.2, 659.3, 784, 1046.5].forEach((f, idx) => {
      tone(ac, { type: "triangle", f0: f, t: idx * 0.055, dur: idx === 3 ? 0.34 : 0.15, gain: 0.085 * v });
    });
  },
};

const ICON_TO_SFX = {
  bell: "bell",
  image: "camera", film: "camera",
  lock: "lock", unlock: "lock",
  sparkle: "bulb", flame: "bulb", bolt: "bulb",
  rocket: "rocket",
  music: "drum", headphones: "drum", speaker: "drum",
  gift: "gift",
  keyboard: "keyboard",
  link: "key", at: "key", pin: "key",
  mail: "envelope", chat: "envelope", inbox: "envelope", megaphone: "envelope",
  queue: "cart", board: "cart", clipboard: "cart",
  clip: "stapler", scissors: "stapler",
  folder: "door", database: "door", server: "door",
  drop: "balloon", sprout: "balloon", heart: "balloon", smile: "balloon",
  medal: "trophy", crown: "trophy",
  doc: "notebook", titles: "notebook", edit: "notebook", cap: "notebook",
  wrench: "hammer", sliders: "hammer", settings: "hammer",
  mic: "mic",
  compass: "plane", upload: "plane", download: "plane", refresh: "plane", expand: "plane",
  dice: "dice",
  alert: "umbrella", ban: "umbrella", trash: "umbrella",
  gamepad: "gamepad",
  clock: "clock", timer: "clock", calendar: "clock", hourglass: "clock",
  analytics: "coin", trenddown: "coin", target: "coin", search: "key",
  team: "guitar", profile: "bulb", help: "bell", play: "guitar", checkcircle: "gift",
  thumbup: "gift", thumbdown: "door", coffee: "bulb", ghost: "balloon", flag: "trophy",
};

export const TACTILE_ICONS = [
  { id: "bell", label: "Колокол", p: "#f97316", s: "#fdba74", bg: "rgba(249,115,22,.16)", anim: "ring", svg: `<path class="ti-s" d="M10 19a2 2 0 0 0 4 0Z"/><path class="ti-p" d="M12 3a1.2 1.2 0 0 1 1.2 1.2v.5A5.8 5.8 0 0 1 18 10.3v3.8l1.6 2.1a1 1 0 0 1-.8 1.6H5.2a1 1 0 0 1-.8-1.6L6 14.1v-3.8a5.8 5.8 0 0 1 4.8-5.6v-.5A1.2 1.2 0 0 1 12 3Z"/>` },
  { id: "camera", label: "Камера", p: "#ec4899", s: "#f9a8d4", bg: "rgba(236,72,153,.16)", anim: "shutter", svg: `<path class="ti-s" d="M4.5 7.5h2.6l1.4-2h7l1.4 2h2.6a2.5 2.5 0 0 1 2.5 2.5v7.5a2.5 2.5 0 0 1-2.5 2.5h-15A2.5 2.5 0 0 1 2 17.5V10a2.5 2.5 0 0 1 2.5-2.5Z"/><circle class="ti-p" cx="12" cy="13.5" r="3.6"/>` },
  { id: "lock", label: "Замок", p: "#eab308", s: "#fde047", bg: "rgba(234,179,8,.16)", anim: "unlock", svg: `<path class="ti-s" d="M8 10V7.5a4 4 0 0 1 8 0V10h-2V7.5a2 2 0 0 0-4 0V10Z"/><rect class="ti-p" x="5" y="10" width="14" height="10.5" rx="3"/><circle fill="var(--surface, #16110e)" cx="12" cy="14.6" r="1.3"/><rect fill="var(--surface, #16110e)" x="11.3" y="15.2" width="1.4" height="2.4" rx=".7"/>` },
  { id: "bulb", label: "Идея", p: "#65a30d", s: "#bef264", bg: "rgba(101,163,13,.16)", anim: "glow", svg: `<rect class="ti-s" x="9" y="18.2" width="6" height="2.5" rx="1.2"/><path class="ti-p" d="M12 3a6.5 6.5 0 0 0-4 11.6c.7.6 1 1.3 1 2.2v.4h6v-.4c0-.9.3-1.6 1-2.2A6.5 6.5 0 0 0 12 3Z"/>` },
  { id: "rocket", label: "Запуск", p: "#0d9488", s: "#5eead4", bg: "rgba(13,148,136,.16)", anim: "launch", svg: `<path class="ti-s" d="M5 19c.3-2.5 1.7-3.8 3.2-4.2l1 1c-.4 1.5-1.7 2.9-4.2 3.2ZM6.5 11.5 4 13.5l3 1 1-2.5ZM12.5 17.5l-2 2.5-1-3 2.5-1Z"/><path class="ti-p" d="M19.8 4.2c-5.4.2-9.6 3.5-11.6 8.3l3.3 3.3c4.8-2 8.1-6.2 8.3-11.6Z"/><circle fill="var(--surface, #16110e)" cx="14.6" cy="9.4" r="1.5"/>` },

  { id: "drum", label: "Барабан", p: "#f59e0b", s: "#fcd34d", bg: "rgba(245,158,11,.16)", anim: "drum", svg: `<path class="ti-s" d="M6.2 4.4 18 9.2l-.7 1.5L5.5 5.9Zm11.6 0L6 9.2l.7 1.5 11.8-4.8Z"/><rect class="ti-p" x="4.5" y="10.5" width="15" height="8.5" rx="2.5"/><path class="ti-s" d="M4.5 13h15v2.2h-15Z"/>` },
  { id: "gift", label: "Подарок", p: "#65a30d", s: "#a3e635", bg: "rgba(101,163,13,.16)", anim: "pop", svg: `<rect class="ti-s" x="5.2" y="11.5" width="13.6" height="8.5" rx="2"/><rect class="ti-p" x="4" y="8" width="16" height="4" rx="1.5"/><path class="ti-s" d="M12 8c-2.6 0-4.2-1-4.2-2.6S9.5 3.4 12 8Zm0 0c2.6 0 4.2-1 4.2-2.6S14.5 3.4 12 8Z"/><rect class="ti-p" x="11" y="8" width="2" height="12"/>` },
  { id: "keyboard", label: "Клавиатура", p: "#14b8a6", s: "#99f6e4", bg: "rgba(20,184,166,.16)", anim: "type", svg: `<rect class="ti-s" x="3" y="6.5" width="18" height="11" rx="3"/><path class="ti-p" d="M6.5 10h1.6v1.6H6.5Zm3 0h1.6v1.6H9.5Zm3 0h1.6v1.6h-1.6Zm3 0h1.6v1.6h-1.6ZM8 13.6h8v1.5H8Z"/>` },
  { id: "key", label: "Ключ", p: "#16a34a", s: "#86efac", bg: "rgba(22,163,74,.16)", anim: "turn", svg: `<path class="ti-s" d="M12.3 13.7 6 20l-1.7-1.7 1.3-1.3-1.3-1.3 1.4-1.4 1.3 1.3 3.7-3.7Z"/><circle class="ti-p" cx="15.5" cy="8.5" r="4.5"/><circle fill="var(--surface, #16110e)" cx="16.4" cy="7.6" r="1.3"/>` },
  { id: "envelope", label: "Письмо", p: "#8b5cf6", s: "#c4b5fd", bg: "rgba(139,92,246,.16)", anim: "glide", svg: `<rect class="ti-s" x="3" y="6" width="18" height="12.5" rx="3"/><path class="ti-p" d="M4.2 6.8h15.6L12 13.2 4.2 6.8Z"/>` },

  { id: "guitar", label: "Гитара", p: "#059669", s: "#6ee7b7", bg: "rgba(5,150,105,.16)", anim: "strum", svg: `<path class="ti-s" d="m14.8 9.2 4-4 1.6 1.6-4 4Z"/><path class="ti-p" d="M13.5 9.8c-1.4-.4-2.8.1-3.6 1.1-.8 1-1.9 1.3-3.1 1.6a3.9 3.9 0 0 0 4.6 6.2c.3-1.2.6-2.3 1.6-3.1 1-.8 1.5-2.2 1.1-3.6Z"/><circle fill="var(--surface, #16110e)" cx="9.6" cy="14.4" r="1.4"/>` },
  { id: "cart", label: "Корзина", p: "#22c55e", s: "#86efac", bg: "rgba(34,197,94,.16)", anim: "roll", svg: `<path class="ti-s" d="M6.5 8h13.2l-1.5 6.8a1.8 1.8 0 0 1-1.8 1.4H8.6a1.8 1.8 0 0 1-1.7-1.4L6.5 8Z"/><path class="ti-p" d="M3.5 5.5h2.4l2 9.5h9.2v1.8H6.5L4.5 7.3H3.5Z"/><circle class="ti-p" cx="9" cy="19.2" r="1.5"/><circle class="ti-p" cx="16.5" cy="19.2" r="1.5"/>` },
  { id: "stapler", label: "Степлер", p: "#7c3aed", s: "#c4b5fd", bg: "rgba(124,58,237,.16)", anim: "snap", svg: `<rect class="ti-s" x="4" y="13.5" width="16" height="4.2" rx="2"/><path class="ti-p" d="M5.5 7.8h12a2.5 2.5 0 0 1 2.5 2.5v1.5a2 2 0 0 1-2 2H6.5a2.5 2.5 0 0 1-2.5-2.5V9.3a1.5 1.5 0 0 1 1.5-1.5Z"/><circle fill="var(--surface, #16110e)" cx="7.2" cy="10.8" r="1"/>` },
  { id: "door", label: "Дверь", p: "#6366f1", s: "#a5b4fc", bg: "rgba(99,102,241,.16)", anim: "knock", svg: `<rect class="ti-s" x="3.5" y="18.6" width="17" height="1.8" rx=".9"/><rect class="ti-p" x="6.5" y="4" width="11" height="15" rx="2"/><circle fill="var(--surface, #16110e)" cx="14.5" cy="12" r="1.2"/>` },
  { id: "balloon", label: "Шарик", p: "#38bdf8", s: "#bae6fd", bg: "rgba(56,189,248,.16)", anim: "float", svg: `<path class="ti-p" d="M12 16.5c-.8 1.4.8 2.2 0 3.7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" fill="none"/><ellipse class="ti-s" cx="12" cy="9.8" rx="5.6" ry="6.6"/><circle fill="rgba(255,255,255,.45)" cx="9.8" cy="7.4" r="1.2"/>` },

  { id: "coin", label: "Монета", p: "#a855f7", s: "#d8b4fe", bg: "rgba(168,85,247,.16)", anim: "flip", svg: `<circle class="ti-s" cx="12" cy="12" r="8.5"/><circle class="ti-p" cx="12" cy="12" r="5.8"/><path fill="var(--surface, #16110e)" d="M11.3 8.4h1.4v1c.9.2 1.5.7 1.6 1.5h-1.3c-.1-.4-.4-.6-1-.6s-.9.2-.9.6c0 .4.3.6 1.1.8 1.3.3 2.1.8 2.1 1.9 0 1-.7 1.7-1.6 1.9v1h-1.4v-1c-1-.2-1.7-.8-1.8-1.7h1.3c.1.5.5.8 1.2.8.6 0 1-.2 1-.7 0-.4-.3-.6-1.2-.8-1.3-.3-2-.8-2-1.8 0-.9.6-1.6 1.5-1.8Z"/>` },
  { id: "notebook", label: "Блокнот", p: "#6366f1", s: "#a5b4fc", bg: "rgba(99,102,241,.16)", anim: "turn", svg: `<rect class="ti-s" x="5.5" y="4" width="13" height="16" rx="2.8"/><path class="ti-p" d="M5.5 6.8A2.8 2.8 0 0 1 8.3 4h7.4a2.8 2.8 0 0 1 2.8 2.8v9.4h-13V6.8Z"/><rect fill="var(--surface, #16110e)" x="9" y="8.5" width="6" height="1.6" rx=".8"/>` },
  { id: "hammer", label: "Молоток", p: "#0ea5e9", s: "#7dd3fc", bg: "rgba(14,165,233,.16)", anim: "strike", svg: `<path class="ti-p" d="m11.5 10.5 2 2-6.2 6.2a1.4 1.4 0 0 1-2-2l6.2-6.2Z"/><path class="ti-s" d="M9.6 6.2c2.2-1.7 5.2-1.4 7.2.6l1.7 1.7-2.6 2.6-2-2-1.7 1.7-2.8-2.8Z"/>` },
  { id: "mic", label: "Микрофон", p: "#ef4444", s: "#fca5a5", bg: "rgba(239,68,68,.16)", anim: "pulse", svg: `<path class="ti-s" d="M6.8 11.2a5.2 5.2 0 0 0 10.4 0h1.6a6.8 6.8 0 0 1-6 6.7V20h2.5v1.6h-6.6V20h2.5v-2.1a6.8 6.8 0 0 1-6-6.7Z"/><rect class="ti-p" x="8.8" y="3.8" width="6.4" height="10.4" rx="3.2"/>` },
  { id: "plane", label: "Самолёт", p: "#f97316", s: "#fdba74", bg: "rgba(249,115,22,.16)", anim: "glide", svg: `<path class="ti-s" d="m10 10.5 2.4-6h2.2l-1.2 6Zm0 3 2.4 6h2.2l-1.2-6Z"/><path class="ti-p" d="M4 10.5h13.5a2.5 2.5 0 0 1 0 3H4l1.4-1.5Z"/>` },

  { id: "dice", label: "Кубики", p: "#0ea5e9", s: "#7dd3fc", bg: "rgba(14,165,233,.16)", anim: "tumble", svg: `<rect class="ti-s" x="10.5" y="4.5" width="9" height="9" rx="2.2"/><rect class="ti-p" x="4.5" y="10.5" width="9.5" height="9.5" rx="2.2"/><circle fill="var(--surface, #16110e)" cx="7.4" cy="13.4" r=".95"/><circle fill="var(--surface, #16110e)" cx="11.1" cy="13.4" r=".95"/><circle fill="var(--surface, #16110e)" cx="9.25" cy="15.25" r=".95"/><circle fill="var(--surface, #16110e)" cx="7.4" cy="17.1" r=".95"/><circle fill="var(--surface, #16110e)" cx="11.1" cy="17.1" r=".95"/>` },
  { id: "umbrella", label: "Зонт", p: "#ef4444", s: "#fca5a5", bg: "rgba(239,68,68,.16)", anim: "pop", svg: `<path class="ti-s" d="M11.2 12.5h1.6v5.2a2.1 2.1 0 0 1-4.2 0h1.6a.5.5 0 0 0 1 0Z"/><path class="ti-p" d="M12 4.5a8 8 0 0 0-8 8c1.3-.9 2.7-.9 4 0 1.3-.9 2.7-.9 4 0 1.3-.9 2.7-.9 4 0 1.3-.9 2.7-.9 4 0a8 8 0 0 0-8-8Z"/>` },
  { id: "gamepad", label: "Геймпад", p: "#fb923c", s: "#fed7aa", bg: "rgba(251,146,60,.16)", anim: "wiggle", svg: `<path class="ti-s" d="M7.2 7.5h9.6a4.2 4.2 0 0 1 4.1 4.9l-.6 3.5a2.4 2.4 0 0 1-4 1.3l-1.6-1.7H9.3l-1.6 1.7a2.4 2.4 0 0 1-4-1.3l-.6-3.5a4.2 4.2 0 0 1 4.1-4.9Z"/><path class="ti-p" d="M7.5 10h1.4v1.4h1.4v1.4H8.9v1.4H7.5v-1.4H6.1v-1.4h1.4Z"/><circle class="ti-p" cx="15.4" cy="11.2" r=".9"/><circle class="ti-p" cx="17.1" cy="12.8" r=".9"/>` },
  { id: "clock", label: "Часы", p: "#ec4899", s: "#f9a8d4", bg: "rgba(236,72,153,.16)", anim: "tick", svg: `<circle class="ti-s" cx="12" cy="12" r="8.5"/><path class="ti-p" d="M11.2 7.2h1.6v4.4l3 2-.9 1.3-3.7-2.4Z"/>` },
  { id: "trophy", label: "Кубок", p: "#eab308", s: "#fde047", bg: "rgba(234,179,8,.16)", anim: "trophy", svg: `<path class="ti-s" d="M8.5 18.2h7v2.2h-7Zm2.6-3.2h1.8v3.4h-1.8ZM5 6.5h2.5v4.5A3.2 3.2 0 0 1 5 7.8Zm14 0h-2.5v4.5a3.2 3.2 0 0 0 2.5-3.2Z"/><path class="ti-p" d="M7 5h10v5a5 5 0 0 1-10 0V5Z"/>` },
];

export function playSfx(name, { force = false, volume = 0.65 } = {}) {
  if (!force && !sfxOn()) return;
  const now = Date.now();
  if (!force && now - lastPlayAt < 55) return;
  lastPlayAt = now;
  const key = SYNTH[name] ? name : (ICON_TO_SFX[name] || "bulb");
  const ac = audio();
  if (!ac) return;
  try { SYNTH[key](ac, Math.max(0.1, Math.min(1, volume))); } catch (_) {}
}

export function mountTactileBoard(container) {
  if (!container) return () => {};
  container.innerHTML = `
    <div class="ti-head">
      <span class="ti-title">Тактильная палитра иконок</span>
      <button type="button" class="btn ti-wave-btn">Волна</button>
    </div>
    <div class="ti-grid" role="group" aria-label="Тактильные иконки">${TACTILE_ICONS.map(ic => `
      <button type="button" class="ti-tile" data-ti="${ic.id}" data-anim="${ic.anim}" title="${ic.label}" aria-label="${ic.label}" style="--ti-p:${ic.p};--ti-s:${ic.s};--ti-bg:${ic.bg}">
        <svg viewBox="0 0 24 24" aria-hidden="true">${ic.svg}</svg>
      </button>`).join("")}
    </div>`;

  const tiles = [...container.querySelectorAll(".ti-tile")];
  const timers = new WeakMap();
  let waveTimers = [];

  const clearWave = () => {
    waveTimers.forEach(clearTimeout);
    waveTimers = [];
  };

  const triggerTile = (tile, { hold = 520, sound = true, volume = 0.72 } = {}) => {
    clearTimeout(timers.get(tile));
    tile.classList.remove("is-lit");
    void tile.offsetWidth;
    tile.classList.add("is-lit");
    if (sound) playSfx(tile.dataset.ti, { force: true, volume });
    if (hold > 0) {
      timers.set(tile, setTimeout(() => tile.classList.remove("is-lit"), hold));
    }
  };

  tiles.forEach(tile => {
    tile.addEventListener("pointerenter", () => triggerTile(tile, { hold: 620, sound: true, volume: 0.55 }));
    tile.addEventListener("click", () => triggerTile(tile, { hold: 780, sound: true, volume: 0.85 }));
  });

  const waveBtn = container.querySelector(".ti-wave-btn");
  waveBtn.addEventListener("click", () => {
    clearWave();
    tiles.forEach(t => t.classList.remove("is-lit"));
    tiles.forEach((tile, idx) => {
      waveTimers.push(setTimeout(() => triggerTile(tile, { hold: 680, sound: true, volume: 0.45 }), idx * 95));
    });
    const finaleAt = tiles.length * 95 + 320;
    waveTimers.push(setTimeout(() => {
      tiles.forEach((tile, idx) => {
        waveTimers.push(setTimeout(() => tile.classList.add("is-lit"), idx * 14));
      });
      playSfx("trophy", { force: true, volume: 0.8 });
    }, finaleAt));
    waveTimers.push(setTimeout(() => {
      tiles.forEach(t => t.classList.remove("is-lit"));
    }, finaleAt + 1900));
  });

  return () => {
    clearWave();
    tiles.forEach(t => clearTimeout(timers.get(t)));
  };
}

const NAV_DUOTONE = {
  queue: { sfx: "gift", p: "#facc15", s: "#fef08a", bg: "rgba(250,204,21,.18)", svg: `<rect class="ti-s" x="3.5" y="3.5" width="17" height="17" rx="4"/><path class="ti-p" d="M9.6 15.6 6.8 12.8l1.5-1.5 1.3 1.3 4.9-4.9 1.5 1.5Z"/>` },
  overview: { sfx: "bulb", p: "#fb923c", s: "#fed7aa", bg: "rgba(251,146,60,.18)", svg: `<rect class="ti-p" x="3.5" y="3.5" width="7.5" height="7.5" rx="2.2"/><rect class="ti-s" x="13" y="3.5" width="7.5" height="7.5" rx="2.2"/><rect class="ti-s" x="3.5" y="13" width="7.5" height="7.5" rx="2.2"/><rect class="ti-p" x="13" y="13" width="7.5" height="7.5" rx="2.2"/>` },
  list: { sfx: "notebook", p: "#f97316", s: "#fdba74", bg: "rgba(249,115,22,.18)", svg: `<rect class="ti-s" x="4" y="4" width="16" height="16" rx="3"/><path class="ti-p" d="M8.5 8h7.5v2H8.5Zm0 3.5h7.5v2H8.5Zm0 3.5h5.5v2H8.5Z"/><circle class="ti-p" cx="6.6" cy="9" r="1"/><circle class="ti-p" cx="6.6" cy="12.5" r="1"/><circle class="ti-p" cx="6.6" cy="16" r="1"/>` },
  board: { sfx: "cart", p: "#fb7185", s: "#fecdd3", bg: "rgba(251,113,133,.18)", svg: `<path class="ti-s" d="M3.5 6.8A2.8 2.8 0 0 1 6.3 4h4.2l1.8 2h5.4a2.8 2.8 0 0 1 2.8 2.8v8.4a2.8 2.8 0 0 1-2.8 2.8H6.3a2.8 2.8 0 0 1-2.8-2.8Z"/><rect class="ti-p" x="6.5" y="10" width="4.4" height="6.5" rx="1.2"/><rect class="ti-p" x="13.1" y="10" width="4.4" height="4.2" rx="1.2"/>` },
  calendar: { sfx: "clock", p: "#ec4899", s: "#f9a8d4", bg: "rgba(236,72,153,.18)", svg: `<rect class="ti-s" x="3.5" y="5" width="17" height="15.5" rx="3"/><path class="ti-p" d="M3.5 8a3 3 0 0 1 3-3h11a3 3 0 0 1 3 3v2.4h-17Z"/><rect class="ti-p" x="7.5" y="2.6" width="2" height="4" rx="1"/><rect class="ti-p" x="14.5" y="2.6" width="2" height="4" rx="1"/><circle class="ti-p" cx="9" cy="14.5" r="1.3"/><circle class="ti-p" cx="15" cy="14.5" r="1.3"/>` },
  titles: { sfx: "key", p: "#14b8a6", s: "#99f6e4", bg: "rgba(20,184,166,.18)", svg: `<rect class="ti-s" x="4.5" y="3.5" width="15" height="17" rx="2.8"/><path class="ti-p" d="M9 3.5h6v7.8l-3-2.1-3 2.1Z"/>` },
  nyaa: { sfx: "rocket", p: "#38bdf8", s: "#bae6fd", bg: "rgba(56,189,248,.18)", svg: `<path class="ti-s" d="M5 19c.3-2.5 1.7-3.8 3.2-4.2l1 1c-.4 1.5-1.7 2.9-4.2 3.2ZM6.5 11.5 4 13.5l3 1 1-2.5ZM12.5 17.5l-2 2.5-1-3 2.5-1Z"/><path class="ti-p" d="M19.8 4.2c-5.4.2-9.6 3.5-11.6 8.3l3.3 3.3c4.8-2 8.1-6.2 8.3-11.6Z"/>` },
  a365: { sfx: "camera", p: "#60a5fa", s: "#bfdbfe", bg: "rgba(96,165,250,.18)", svg: `<rect class="ti-s" x="3" y="4.5" width="18" height="12.5" rx="2.8"/><rect class="ti-s" x="8" y="18.6" width="8" height="1.9" rx=".95"/><path class="ti-p" d="M10 8.2 15.6 10.8 10 13.4Z"/>` },
  parser: { sfx: "plane", p: "#818cf8", s: "#c7d2fe", bg: "rgba(129,140,248,.18)", svg: `<rect class="ti-s" x="3.5" y="4.5" width="17" height="11.5" rx="2.6"/><path class="ti-p" d="M12 18.8 8.4 15.2h2.4v-5h2.4v5h2.4Z"/>` },
  luatools: { sfx: "gamepad", p: "#22d3ee", s: "#a5f3fc", bg: "rgba(34,211,238,.18)", svg: `<path class="ti-s" d="M7.2 7.5h9.6a4.2 4.2 0 0 1 4.1 4.9l-.6 3.5a2.4 2.4 0 0 1-4 1.3l-1.6-1.7H9.3l-1.6 1.7a2.4 2.4 0 0 1-4-1.3l-.6-3.5a4.2 4.2 0 0 1 4.1-4.9Z"/><path class="ti-p" d="M7.5 10h1.4v1.4h1.4v1.4H8.9v1.4H7.5v-1.4H6.1v-1.4h1.4Z"/><circle class="ti-p" cx="15.4" cy="11.2" r=".95"/><circle class="ti-p" cx="17.1" cy="12.8" r=".95"/>` },
  messages: { sfx: "envelope", p: "#a78bfa", s: "#ddd6fe", bg: "rgba(167,139,250,.18)", svg: `<path class="ti-s" d="M4.5 5h15A2.5 2.5 0 0 1 22 7.5v8.2a2.5 2.5 0 0 1-2.5 2.5H9.2L4.5 21.5v-3.3A2.5 2.5 0 0 1 2 15.7V7.5A2.5 2.5 0 0 1 4.5 5Z"/><circle class="ti-p" cx="8.8" cy="11.6" r="1.2"/><circle class="ti-p" cx="12" cy="11.6" r="1.2"/><circle class="ti-p" cx="15.2" cy="11.6" r="1.2"/>` },
  feed: { sfx: "bell", p: "#e879f9", s: "#f5d0fe", bg: "rgba(232,121,249,.18)", svg: `<circle class="ti-s" cx="12" cy="12" r="8.5"/><path class="ti-p" d="M11.1 7h1.8v4.5l3 2-.9 1.4-3.9-2.5Z"/>` },
  team: { sfx: "guitar", p: "#34d399", s: "#a7f3d0", bg: "rgba(52,211,153,.18)", svg: `<circle class="ti-s" cx="16.5" cy="8.2" r="2.7"/><path class="ti-s" d="M14 19.5c0-2.6 2-4.6 4.6-4.6 1.2 0 2.3.5 3 1.3V19.5Z"/><circle class="ti-p" cx="9.2" cy="8.2" r="3.4"/><path class="ti-p" d="M3 19.5c0-3.3 2.8-5.6 6.2-5.6s6.2 2.3 6.2 5.6Z"/>` },
  analytics: { sfx: "trophy", p: "#a3e635", s: "#d9f99d", bg: "rgba(163,230,53,.18)", svg: `<rect class="ti-s" x="4" y="11" width="4.2" height="9" rx="1.4"/><rect class="ti-p" x="9.9" y="4.5" width="4.2" height="15.5" rx="1.4"/><rect class="ti-s" x="15.8" y="8" width="4.2" height="12" rx="1.4"/>` },
  services: { sfx: "lock", p: "#facc15", s: "#fef08a", bg: "rgba(250,204,21,.18)", svg: `<rect class="ti-p" x="3.5" y="4.5" width="17" height="6.8" rx="2"/><rect class="ti-s" x="3.5" y="13" width="17" height="6.8" rx="2"/><circle fill="var(--surface, #16110e)" cx="7.5" cy="7.9" r="1.2"/><circle fill="var(--surface, #16110e)" cx="7.5" cy="16.4" r="1.2"/>` },
  profile: { sfx: "coin", p: "#f472b6", s: "#fbcfe8", bg: "rgba(244,114,182,.18)", svg: `<circle class="ti-p" cx="12" cy="8.2" r="4"/><path class="ti-s" d="M4.5 20c0-3.8 3.4-6.4 7.5-6.4s7.5 2.6 7.5 6.4Z"/>` },
  settings: { sfx: "hammer", p: "#94a3b8", s: "#e2e8f0", bg: "rgba(148,163,184,.18)", svg: `<path class="ti-s" d="M19.4 13a7.6 7.6 0 0 0 .1-2l2-1.5-2-3.4-2.3.9a7.6 7.6 0 0 0-1.7-1L15 3.5h-4l-.5 2.5a7.6 7.6 0 0 0-1.7 1l-2.3-.9-2 3.4 2 1.5a7.6 7.6 0 0 0 .1 2l-2 1.5 2 3.4 2.3-.9a7.6 7.6 0 0 0 1.7 1l.5 2.5h4l.5-2.5a7.6 7.6 0 0 0 1.7-1l2.3.9 2-3.4Z"/><circle class="ti-p" cx="13" cy="12" r="3.2"/>` },
};

function upgradeNavIcons() {
  const items = document.querySelectorAll("#fan-menu .fan-it");
  items.forEach(btn => {
    const key = btn.dataset.tab || (btn.id === "more-settings" ? "settings" : "");
    const spec = NAV_DUOTONE[key];
    const ic = btn.querySelector(".tab-ic");
    if (!spec || !ic || ic.dataset.tiUpgraded === "1") return;
    ic.dataset.tiUpgraded = "1";
    ic.classList.add("ti-nav");
    ic.style.setProperty("--ti-p", spec.p);
    ic.style.setProperty("--ti-s", spec.s);
    ic.style.setProperty("--ti-bg", spec.bg);
    ic.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${spec.svg}</svg>`;
    const pulse = (vol) => {
      if (sfxOn()) playSfx(spec.sfx, { volume: vol });
      moveIcon(ic, key);
      if (currentMotion() !== "off") {
        ic.classList.remove("is-lit");
        void ic.offsetWidth;
        ic.classList.add("is-lit");
        clearTimeout(ic._t);
        ic._t = setTimeout(() => ic.classList.remove("is-lit"), 520);
      }
    };
    btn.addEventListener("pointerenter", () => pulse(0.28), { passive: true });
    btn.addEventListener("pointerdown", () => pulse(0.45), { passive: true });
    btn.addEventListener("focus", () => moveIcon(ic, key));
  });

  const tbMap = [
    ["#ib-bell", "bell", "ring"],
    ["#lofi-btn", "drum", "drum"],
    ["#tools-btn", "hammer", "strike"],
    ["#open-watch", "guitar", "pop"],
    ["#open-cmdk", "keyboard", "type"],
  ];
  tbMap.forEach(([sel, sfx, anim]) => {
    const el = document.querySelector(sel);
    if (!el || el.dataset.tiWired === "1") return;
    el.dataset.tiWired = "1";
    el.dataset.tbAnim = anim;
    el.addEventListener("pointerdown", () => {
      if (sfxOn()) playSfx(sfx, { volume: 0.36 });
      if (currentMotion() !== "off") {
        el.classList.remove("is-tb-pop");
        void el.offsetWidth;
        el.classList.add("is-tb-pop");
        clearTimeout(el._t);
        el._t = setTimeout(() => el.classList.remove("is-tb-pop"), 460);
      }
    }, { passive: true });
  });
}

let globalStarted = false;

export function startGlobalTactileIcons() {
  if (globalStarted || typeof document === "undefined") return;
  globalStarted = true;
  upgradeNavIcons();
  document.addEventListener("pointerdown", ev => {
    if (ev.button !== 0) return;
    const target = ev.target && ev.target.closest ? ev.target.closest("button, a, [role='button'], .tab-btn") : null;
    if (!target || target.classList.contains("ti-tile") || target.classList.contains("fan-it") || target.disabled) return;
    const icon = target.querySelector(".ei[data-icon]");
    if (!icon) return;
    const name = icon.dataset.icon;
    if (!name) return;
    if (sfxOn()) playSfx(name, { volume: 0.42 });
    if (currentMotion() !== "off") {
      icon.classList.remove("is-pop");
      void icon.offsetWidth;
      icon.classList.add("is-pop");
      setTimeout(() => icon.classList.remove("is-pop"), 460);
    }
  }, { passive: true });
}
