const FILES = import.meta.glob("./voice/*.{ogg,opus,mp3,webm,wav}", { eager: true, query: "?url", import: "default" });

export const LINES = {
  hello: { text: "Привет!", label: "Привет", clip: "hello", at: .55 },
  morning: { text: "Доброе утро!", label: "Доброе утро", clip: "hello", at: .5 },
  night: { text: "Спокойной ночи", label: "Спокойной ночи", clip: "hello", at: .45 },
  love: { text: "Я тебя люблю", label: "Люблю", clip: "love", at: 1.75 },
  welcome: { text: "Добро пожаловать, господин", label: "Встретить", clip: "welcome", at: .45 },
};

const VOWEL = { а: "a", я: "a", о: "o", ё: "o", у: "u", ю: "u", э: "e", е: "e", и: "i", ы: "i" };
const NONE = { a: 0, o: 0, u: 0, e: 0, i: 0 };

export function lipsOf(text) {
  const out = [];
  let t = 0;
  for (const c of text.toLowerCase()) {
    const v = VOWEL[c], d = v ? .165 : /[бпмвф]/.test(c) ? .085 : /[а-я]/.test(c) ? .062 : /[,.!?;:]/.test(c) ? .2 : .03;
    out.push({ t, d, v, gap: !/[а-яё]/.test(c), shut: /[бпм]/.test(c) });
    t += d;
  }
  return { list: out, length: t };
}

let audio = null;
const clips = new Map();
async function voiceOf(who, id) {
  const key = `${who}-${id}`, url = Object.entries(FILES).find(([k]) => k.includes(`/${key}.`))?.[1];
  if (!url) return null;
  if (!clips.has(key)) clips.set(key, fetch(url).then(r => r.arrayBuffer()).then(b => (audio ||= new window.AudioContext()).decodeAudioData(b)).catch(() => null));
  return clips.get(key);
}

export function speaker(who, level = () => 1) {
  const mouth = { ...NONE };
  let now = null, turn = 0;
  const stop = () => { turn++; try { now?.node?.stop(); } catch (_) { } now = null; };
  return {
    stop,
    get line() { return now && now.t >= 0 && now.t < now.length + .9 ? now.text : ""; },
    get talking() { return !!now && now.t < now.length; },
    async say(id) {
      stop();
      const line = LINES[id], lips = lipsOf(line.text), mine = turn;
      now = { text: line.text, lips, length: lips.length, scale: 1, t: -line.at, node: null, meter: null };
      const me = now, sound = await voiceOf(who, id);
      if (!sound || mine !== turn || !audio) return;
      if (audio.state === "suspended") await audio.resume().catch(() => {});
      if (mine !== turn) return;
      const node = audio.createBufferSource(), gain = audio.createGain(), meter = audio.createAnalyser();
      node.buffer = sound;
      gain.gain.value = level();
      meter.fftSize = 512;
      node.connect(meter).connect(gain).connect(audio.destination);
      me.length = sound.duration;
      me.scale = lips.length / sound.duration;
      node.start(audio.currentTime + Math.max(0, -me.t));
      Object.assign(me, { node, meter, wave: new Float32Array(512) });
    },
    tick(dt) {
      const goal = { ...NONE };
      if (now) {
        now.t += dt;
        const t = now.t * now.scale, s = t >= 0 && now.lips.list.find(a => t < a.t + a.d);
        if (s) {
          const u = Math.max(0, Math.min(1, (t - s.t) / Math.max(s.d, .01)));
          let power = .3 + .7 * Math.sin(Math.pow(u, .75) * Math.PI);
          if (now.meter) { now.meter.getFloatTimeDomainData(now.wave); power = Math.min(1, Math.sqrt(now.wave.reduce((n, x) => n + x * x, 0) / now.wave.length) * 6); }
          const v = s.v || (!s.gap && !s.shut && now.lips.list.slice(now.lips.list.indexOf(s)).find(a => a.v)?.v);
          if (v) goal[v] = (s.v ? .96 : .38) * power;
        }
        if (now.t > now.length + 1) now = null;
      }
      const k = 1 - Math.exp(-dt * 24);
      for (const v in mouth) mouth[v] += (goal[v] - mouth[v]) * k;
      return mouth;
    },
  };
}
