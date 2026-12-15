import * as THREE from "three";
import { canvas, tex, lit, mesh } from "./night-kit.js";
import { onSofa } from "./night-sofa.js";
import paint from "./coin.webp?url";
import bumps from "./coin-n.webp?url";
import gloss from "./coin-m.webp?url";

const R = .23, T = .08, FLOOR = .034, REEDS = 132, FRAME = 126;
const FACE = [[.955, T - .03, 0, 1], [.957, T - .03, -1, 0], [.958, T - .008, -.9, .4], [.966, T, -.3, 1], [.986, T, .3, 1], [.997, T - .01, .9, .4], [1, T - .022, 1, 0]];
const SPIN = [[0, -.364, -.823, -.031, .435, -.056, .063], [6, -.371, -.736, -.11, .555, -.019, .056], [12, -.396, -.586, -.252, .661, .03, .011], [16, -.373, -.47, -.32, .733, .037, -.041], [20, -.36, -.361, -.378, .773, .067, -.074], [24, -.337, -.277, -.414, .799, .056, -.093], [30, -.284, -.172, -.447, .831, .041, -.089], [36, -.212, -.072, -.47, .854, .022, -.067], [42, -.096, .057, -.489, .865, .004, -.037], [48, -.076, .21, -.487, .844, -.015, -.007], [54, -.051, .343, -.476, .808, .037, .019], [60, .034, .411, -.486, .771, 0, .037], [64, .125, .447, -.501, .731, .004, .041], [68, .225, .484, -.51, .674, .019, .037], [72, .313, .531, -.501, .608, .033, .026], [76, .412, .557, -.496, .523, .03, -.004], [80, .479, .566, -.489, .459, 0, -.056], [84, .541, .59, -.456, .39, .037, -.093], [90, .628, .617, -.391, .269, .03, -.093], [96, .68, .639, -.31, .185, .015, -.085], [102, .725, .655, -.195, .083, .007, -.048], [108, .749, .656, -.087, -.002, 0, -.03], [114, .759, .646, -.043, -.075, .019, .007], [120, .759, .631, -.028, -.156, .011, .03], [126, .754, .605, .012, -.255, .022, .052]];

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ramp = (t, a, b) => { const k = clamp((t - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };

export const FLIGHT = { up: [0, .95], slow: [.8, 4.5], down: [4.42, 5.3], seen: [.12, .9, 4.55, 5.55], end: 5.9 };

function studio(pm) {
  const [c, x] = canvas(512, 256);
  x.fillStyle = "#07040f";
  x.fillRect(0, 0, 512, 256);
  const lamp = (px, py, rx, ry, color, k) => [-512, 0, 512].forEach(by => {
    x.save();
    x.translate(px + by, py);
    x.scale(rx, ry);
    const g = x.createRadialGradient(0, 0, 0, 0, 0, 1);
    g.addColorStop(0, `rgba(${color},${k})`);
    g.addColorStop(.45, `rgba(${color},${k * .55})`);
    g.addColorStop(1, `rgba(${color},0)`);
    x.fillStyle = g;
    x.fillRect(-1, -1, 2, 2);
    x.restore();
  });
  lamp(90, 120, 120, 64, "255,40,140", .75);
  lamp(250, 150, 120, 70, "110,44,230", .7);
  lamp(400, 120, 130, 60, "190,60,220", .6);
  lamp(330, 210, 150, 40, "255,60,70", .5);
  lamp(200, 46, 60, 26, "206,232,255", 1);
  lamp(430, 60, 46, 22, "236,226,255", 1);
  lamp(20, 40, 40, 20, "180,214,255", .9);
  const t = tex(c), p = (t.mapping = THREE.EquirectangularReflectionMapping, pm.fromEquirectangular(t));
  t.dispose();
  return p;
}

function shape() {
  const p = [], n = [], uv = [], idx = [], side = (x, y, s) => [((x * .5 + .5) + (s < 0 ? 1 : 0)) / 2, .5 + y * .5 * s];
  const add = (x, y, z, nx, ny, nz, u, v) => { const l = Math.hypot(nx, ny, nz); p.push(x * R, y * R, z * R); n.push(nx / l, ny / l, nz / l); uv.push(u, v); return p.length / 3 - 1; };
  const quad = (a, b, c, d, s) => idx.push(...(s > 0 ? [a, b, c, b, d, c] : [a, c, b, b, c, d]));
  for (const s of [1, -1]) {
    const mid = add(0, 0, FACE[0][1] * s, 0, 0, s, ...side(0, 0, s)), N = 144, rows = [];
    for (let j = 0; j <= N; j++) {
      const a = j / N * Math.PI * 2, c = Math.cos(a), d = Math.sin(a);
      rows.push([add(c * .955, d * .955, FACE[0][1] * s, 0, 0, s, ...side(c * .955, d * .955, s)), ...FACE.map(([r, z, nr, nz]) => add(c * r, d * r, z * s, c * nr, d * nr, nz * s, .003, .003))]);
    }
    for (let j = 0; j < N; j++) {
      const a = rows[j], b = rows[j + 1];
      idx.push(...(s > 0 ? [mid, a[0], b[0]] : [mid, b[0], a[0]]));
      for (let i = 1; i < FACE.length; i++) quad(a[i], a[i + 1], b[i], b[i + 1], s);
    }
  }
  const e = T - .022, M = REEDS * 4, ring = [];
  for (let j = 0; j <= M; j++) {
    const k = j % 4, a = (j + (k === 1 || k === 3 ? .35 : 0)) / M * Math.PI * 2, r = k < 2 ? 1 : .986, t = [-.7, .7, .5, -.5][k], c = Math.cos(a), d = Math.sin(a);
    ring.push([-1, 1].map(s => add(c * r, d * r, e * s, c - d * t, d + c * t, 0, .003, .003)));
  }
  for (let j = 0; j < M; j++) quad(ring[j][0], ring[j + 1][0], ring[j][1], ring[j + 1][1], 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(p, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(n, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

export function coin(ctx, parent) {
  const load = (url, color) => { const t = new THREE.TextureLoader().load(url); if (color) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 16; return t; };
  const maps = [load(paint, true), load(bumps), load(gloss)], light = studio(ctx.pm), mat = lit({ map: maps[0], normalMap: maps[1], roughnessMap: maps[2], metalnessMap: maps[2], roughness: 1, metalness: 1, normalScale: new THREE.Vector2(1.15, 1.15), emissive: "#ffffff", emissiveMap: maps[0], emissiveIntensity: .03, envMap: light.texture });
  const body = mesh(shape(), mat), at = onSofa(-1.42, .62), home = new THREE.Vector3(at.x, FLOOR + .76, at.z), over = onSofa(-.2, 1.7), top = new THREE.Vector3(over.x, 2.35, over.z);
  body.userData.rough = .3;
  body.userData.pick = { kind: "coin" };
  body.position.copy(home);
  const grab = new THREE.Mesh(new THREE.SphereGeometry(R * 1.25, 12, 8), new THREE.MeshBasicMaterial({ visible: false }));
  grab.userData.pick = { kind: "coin" };
  grab.userData.part = { id: "coin" };
  grab.layers.set(1);
  grab.position.copy(home);
  const [c, x] = canvas(64, 64), g = x.createRadialGradient(32, 32, 2, 32, 32, 31);
  [[0, 1], [.35, .7], [.7, .2], [1, 0]].forEach(([k, v]) => g.addColorStop(k, `rgba(0,0,0,${v})`));
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  const shade = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex(c), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
  parent.add(body, grab, shade);

  const yaw = 1.2, pitch = .42, far = 1.2, back = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)), eye = top.clone().addScaledVector(back, far);
  const lens = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().lookAt(eye, top, new THREE.Vector3(0, 1, 0))), right = new THREE.Vector3(1, 0, 0).applyQuaternion(lens), up = new THREE.Vector3(0, 1, 0).applyQuaternion(lens);
  const rest = new THREE.Quaternion(), turn = new THREE.Quaternion(), key = new THREE.Quaternion(), extra = new THREE.Quaternion(), flip = new THREE.Vector3(1, 0, 0), v = [], place = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1), path = new THREE.Vector3();
  const S = { t: -1, yaw: .5, over: 0, glow: 0, near: 0 };

  const spun = f => {
    let i = 0;
    while (i < SPIN.length - 2 && SPIN[i + 1][0] <= f) i++;
    const a = SPIN[Math.max(0, i - 1)], b = SPIN[i], d = SPIN[i + 1], e = SPIN[Math.min(SPIN.length - 1, i + 2)], h = d[0] - b[0], u = clamp((f - b[0]) / h, 0, 1);
    for (let k = 1; k < 7; k++) {
      const m0 = a === b ? d[k] - b[k] : (d[k] - a[k]) / (d[0] - a[0]) * h, m1 = e === d ? d[k] - b[k] : (e[k] - b[k]) / (e[0] - b[0]) * h;
      v[k] = (2 * u ** 3 - 3 * u ** 2 + 1) * b[k] + (u ** 3 - 2 * u ** 2 + u) * m0 + (3 * u ** 2 - 2 * u ** 3) * d[k] + (u ** 3 - u ** 2) * m1;
    }
    return v;
  };

  const me = {
    body, hits: [grab], home, at: () => body.position, state: S,
    get flying() { return S.t >= 0; },
    toss() { S.t = 0; },
    reset() { S.t = -1; },
    shot() {
      if (S.t < 0) return null;
      const [a, b, c2, d] = FLIGHT.seen, k = ramp(S.t, a, b) * (1 - ramp(S.t, c2, d));
      return k > 0 ? { k, eye, look: top, roll: 0, soft: k * .9, wide: 0 } : null;
    },
    tick(T, dt, o) {
      S.over += ((o.over ? 1 : 0) - S.over) * (1 - Math.exp(-dt * 6));
      if (!o.still) S.yaw += dt * (.55 + S.over * 2.2);
      const seen = Math.sin(S.yaw - Math.atan2(o.cam.position.x - home.x, o.cam.position.z - home.z) - Math.PI / 2);
      rest.setFromAxisAngle(Y, S.yaw).multiply(extra.setFromAxisAngle(Z, ramp(seen, -.14, .14) * Math.PI));
      S.glow += ((S.t >= 0 ? 1 : 0) - S.glow) * (1 - Math.exp(-dt * 5));
      S.near += ((o.near && S.t < 0 ? 1 : 0) - S.near) * (1 - Math.exp(-dt * 3));
      mat.emissiveIntensity = .2 + S.near * .5 - S.glow * .17 + S.over * .08;
      mat.envMapIntensity = 2 + S.near * 2 + S.over * .6 + S.glow * .5;
      if (S.t < 0) { body.position.copy(home); body.position.y += S.over * .05 + (o.still ? 0 : Math.sin(T * 1.7) * .022); body.quaternion.copy(rest); }
      else {
        const t = S.t, { up: [u0, u1], slow: [s0, s1], down: [d0, d1] } = FLIGHT;
        const s = spun(clamp((t - s0) / (s1 - s0), 0, 1) * FRAME), view = .8728 * far * .5;
        place.copy(top).addScaledVector(right, s[5] * view * 1.6).addScaledVector(up, s[6] * view * 1.6);
        const rise = clamp((t - u0) / (u1 - u0), 0, 1), fall = clamp((t - d0) / (d1 - d0), 0, 1), lift = 1 - (1 - rise) ** 2.6, drop = fall ** 2;
        path.copy(home).lerp(place, lift);
        path.y += Math.sin(rise * Math.PI) * .35;
        if (fall > 0) path.lerp(home, fall * .35 + drop * .65);
        const hop = t - d1;
        if (hop > 0) path.y += Math.abs(Math.sin(Math.min(hop / .5, 1) * Math.PI * 2)) * .11 * Math.max(0, 1 - hop / .5);
        key.set(s[1], s[2], s[3], s[4]).normalize();
        turn.copy(lens).multiply(extra.setFromAxisAngle(flip, -Math.PI * 4 * (1 - rise) ** 2 + Math.PI * 4 * drop)).multiply(key);
        turn.slerp(rest, Math.max(1 - ramp(t, 0, .16), ramp(t, d1 - .14, d1 + .34)));
        body.position.copy(path);
        body.quaternion.copy(turn);
        S.t += dt;
        if (S.t > FLIGHT.end) S.t = -1;
      }
      grab.position.copy(body.position);
      const h = body.position.y - home.y, near = clamp(1 - h * .9, 0, 1), q = body.quaternion, flat = Math.abs(2 * (q.x * q.z + q.w * q.y)), deep = Math.abs(1 - 2 * (q.x * q.x + q.y * q.y));
      shade.position.set(body.position.x, FLOOR, body.position.z);
      shade.scale.set(R * (.55 + deep * 1.2 + h * .8), 1, R * (.55 + flat * 1.2 + h * .8));
      shade.material.opacity = .6 * near * near;
      shade.visible = near > .02;
    },
    dispose() { maps.forEach(m => m.dispose()); light.dispose(); shade.material.map.dispose(); },
  };
  return me;
}
