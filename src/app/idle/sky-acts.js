const KIND = { plane: 1, star: 4, storm: 5, birds: 6, lanterns: 7, bats: 8, aurora: 9 };
const LONG = { plane: 34, star: 1.4, storm: 7, birds: 38, lanterns: 46, bats: 13, aurora: 40 };
const NIGHT = {
  winter: { aurora: 4, plane: 2, star: 3 },
  spring: { lanterns: 4, plane: 3, star: 3 },
  summer: { storm: 4, plane: 3, star: 4 },
  autumn: { birds: 3, plane: 3, star: 3 },
  halloween: { bats: 5, plane: 2, star: 2 },
};
const DAY = {
  winter: { plane: 4, birds: 2 },
  spring: { plane: 3, birds: 4 },
  summer: { plane: 4, birds: 3, storm: 2 },
  autumn: { birds: 5, plane: 2 },
  halloween: { bats: 4, birds: 2, plane: 2 },
};
const REST = [4, 13];

export function skyActs(season) {
  const slots = [null, null];
  let next = null, last = "";
  const pick = table => {
    const list = Object.entries(table).filter(([name]) => name !== last && !slots.some(s => s?.name === name));
    let roll = Math.random() * list.reduce((sum, [, w]) => sum + w, 0);
    return (list.find(([, w]) => (roll -= w) < 0) || list[0])?.[0];
  };
  return {
    step(time, night) {
      slots.forEach((s, i) => { if (s && time - s.from > LONG[s.name]) slots[i] = null; });
      next ??= time + 3;
      if (time >= next) {
        const free = slots.indexOf(null), name = free < 0 ? null : pick((night > 0.5 ? NIGHT : DAY)[season]);
        if (name) { slots[free] = { name, from: time, seed: Math.random() }; last = name; }
        next = time + REST[0] + Math.random() * (REST[1] - REST[0]);
      }
      return slots.flatMap(s => s ? [KIND[s.name], time - s.from, s.seed, LONG[s.name]] : [0, 0, 0, 1]);
    },
  };
}

export const ACTS_GLSL = `
uniform vec4 uAct[2];
float seg(vec2 p, vec2 a, vec2 b) { vec2 d = b - a; return length(p - a - d * clamp(dot(p - a, d) / dot(d, d), 0.0, 1.0)); }
vec3 dot3(vec2 p, vec2 at, float r, vec3 tint) { float d = length(p - at); return tint * (smoothstep(r, r * 0.35, d) + 0.22 * exp(-d / (r * 2.2))); }
float wing(vec2 q, float s, float flap) { q /= s; float x = abs(q.x); return smoothstep(0.16, 0.05, abs(q.y - x * flap + x * x * 0.5 * flap)) * smoothstep(1.0, 0.8, x); }
void act(vec4 a, vec2 sp, float h, inout vec3 c) {
  if (a.x < 0.5) return;
  float t = a.y, k = t / a.w, side = a.z < 0.5 ? 1.0 : -1.0, wide = uAspect * 0.5, dark = uNight;
  float room = smoothstep(0.0, 0.05, k) * smoothstep(1.0, 0.95, k);
  if (a.x < 1.5) {
    vec2 at = vec2(side * mix(-wide - 0.1, wide + 0.1, k), 0.2 + 0.2 * fract(a.z * 7.3) + 0.05 * k), q = sp - at;
    q.x *= side;
    float trail = smoothstep(0.0024 + 0.004 * clamp(-q.x, 0.0, 0.5), 0.0, abs(q.y + 0.03 * q.x)) * smoothstep(-0.55, -0.02, q.x) * step(q.x, -0.012);
    c += trail * mix(vec3(0.16), vec3(0.035, 0.045, 0.065), dark);
    float body = max(smoothstep(0.0016, 0.0006, seg(q, vec2(-0.010, 0), vec2(0.011, 0.001))), smoothstep(0.0013, 0.0004, seg(q, vec2(0.002, 0), vec2(-0.006, -0.0055))));
    c = mix(c, mix(vec3(0.93, 0.95, 0.98), vec3(0.03, 0.035, 0.05), dark), body * 0.85);
    float beat = fract(t * 0.85);
    c += dark * (dot3(q, vec2(-0.006, -0.0055), 0.0021, vec3(0.9, 0.08, 0.05)) + dot3(q, vec2(0.0105, 0.001), 0.0019, vec3(0.75, 0.72, 0.6)) + dot3(q, vec2(-0.010, 0.0015), 0.0032, vec3(1.0)) * (step(beat, 0.06) + step(abs(beat - 0.17), 0.03)));
  } else if (a.x < 4.5) {
    vec2 from = vec2(mix(-0.7, 0.5, fract(a.z * 9.7)) * wide, 0.32 + 0.15 * fract(a.z * 3.3)), dir = normalize(vec2(side, -0.42)), head = from + dir * t * 0.62, q = sp - head;
    float back = -dot(q, dir), along = max(back, 0.0), off = abs(dot(q, vec2(-dir.y, dir.x)));
    c += dark * step(0.0, back) * exp(-along * 13.0) * smoothstep(0.0022, 0.0, off) * vec3(0.8, 0.9, 1.0) * sin(3.1416 * clamp(k, 0.0, 1.0));
  } else if (a.x > 5.5 && a.x < 6.5) {
    vec2 lead = vec2(side * mix(-wide - 0.25, wide + 0.25, k), 0.12 + 0.16 * fract(a.z * 6.1) + 0.03 * k);
    for (int i = 0; i < 13; i++) {
      float f = float(i), r = floor((f + 1.0) * 0.5), s = mod(f, 2.0) < 0.5 ? 1.0 : -1.0;
      vec2 q = sp - lead - vec2(-side * r * 0.018, s * r * 0.0068 + 0.0022 * sin(t * 0.9 + f * 1.7));
      if (abs(q.x) < 0.012) c = mix(c, mix(vec3(0.10, 0.11, 0.14), vec3(0.20, 0.23, 0.29), dark), wing(q, 0.0078, 0.75 * sin(t * 7.0 + f * 0.8)) * 0.85);
    }
  } else if (a.x > 6.5 && a.x < 7.5) {
    for (int i = 0; i < 16; i++) {
      float f = float(i), s = hash(vec2(f, a.z * 17.0)), z = 0.5 + 0.9 * hash(vec2(f + 4.0, a.z)), up = t * 0.016 * z - 0.12 * hash(vec2(f, 3.0));
      vec2 q = sp - vec2(mix(-0.95, 0.95, s) * wide + 0.02 * sin(t * 0.3 + f) + t * 0.0022, -0.07 + up);
      float r = 0.0040 * z, flame = 0.8 + 0.2 * sin(t * (5.0 + s * 4.0) + f * 3.0), shape = smoothstep(1.0, 0.8, max(abs(q.x) / (r * (0.78 + 0.18 * clamp(q.y / r, -1.0, 1.0))), abs(q.y) / (r * 1.25)));
      c += dark * room * step(0.0, up) * smoothstep(0.62, 0.40, up) * flame * (shape * mix(vec3(1.0, 0.62, 0.22), vec3(0.75, 0.22, 0.05), clamp(q.y / r * 0.5 + 0.5, 0.0, 1.0)) + vec3(0.30, 0.12, 0.03) * exp(-length(q) / (r * 2.4)));
    }
  } else if (a.x > 7.5 && a.x < 8.5) {
    for (int i = 0; i < 26; i++) {
      float f = float(i), r1 = hash(vec2(f, a.z * 31.0)), r2 = hash(vec2(f + 9.0, a.z)), go = t * (0.13 + 0.07 * r1) - 0.5 * r2;
      vec2 q = sp - vec2(side * (go - wide * 0.55), -0.02 + 0.33 * go * (0.4 + r2) + 0.05 * sin(t * (1.7 + r1) + f) + 0.10 * r1);
      if (go > 0.0 && abs(q.x) < 0.03) c = mix(c, vec3(0.006, 0.005, 0.012), wing(q, 0.007 + 0.011 * r1, 0.9 * sin(t * (15.0 + 6.0 * r2) + f)) * 0.94);
    }
  } else if (a.x > 8.5) {
    float x = sp.x * 1.6 + 0.35 * fbm(vec2(sp.x * 2.0 + a.z * 9.0, t * 0.05)), fold = fbm(vec2(x * 3.2 + t * 0.03, t * 0.06 + a.z * 5.0)), ray = 0.55 + 0.45 * noise(vec2(x * 46.0 + fold * 9.0, t * 0.35));
    float base = 0.10 + 0.13 * fold + 0.05 * sin(x * 2.6 + t * 0.07), y = sp.y - base, veil = smoothstep(0.0, 0.025, y) * exp(-max(y, 0.0) * 6.5) * ray * smoothstep(0.30, 0.62, fold + 0.12);
    c += dark * smoothstep(0.022, 0.025, length(sp - uMoon)) * smoothstep(0.0, 0.2, k) * smoothstep(1.0, 0.75, k) * veil * mix(vec3(0.06, 0.42, 0.26), vec3(0.24, 0.12, 0.40), clamp(y * 3.6, 0.0, 1.0));
  }
}
float stormOf(vec4 a) {
  if (a.x != 5.0) return 0.0;
  float t = a.y, beat = floor(t * 1.4), on = step(0.45, hash(vec2(beat, a.z * 13.0))), f = fract(t * 1.4);
  return on * (exp(-f * 9.0) + 0.7 * exp(-abs(f - 0.22) * 22.0)) * smoothstep(7.0, 5.5, t);
}
float stormAt(vec4 a, vec2 sp) { float beat = floor(a.y * 1.4); vec2 e = sp - vec2(mix(-0.8, 0.8, hash(vec2(beat, a.z))) * uAspect * 0.5, 0.05 + 0.3 * hash(vec2(beat + 2.0, a.z))); return exp(-dot(e, e) * 7.0); }
`;
