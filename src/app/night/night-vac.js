import * as THREE from "three";
import { mesh, glow } from "./night-kit.js";
import { SOFA } from "./night-sofa.js";

const DOCK = { x: -.86, z: 1.78 };
const AREA = { left: -1.9, right: 3.4, near: 5.3, far: 1.85 };
const R = .5;
const DECK = .2;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
let clear = [];
export const keepClear = list => { clear = list; };
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

function blocked(x, z) {
  if (x < AREA.left || x > AREA.right || z < AREA.far || z > AREA.near) return true;
  if (clear.some(([a, b, r]) => Math.hypot(x - a, z - b) < r + R)) return true;
  const dx = x - SOFA.x, dz = z - SOFA.z, c = Math.cos(SOFA.yaw), s = Math.sin(SOFA.yaw), lx = dx * c - dz * s, lz = dx * s + dz * c;
  if (Math.abs(lx) < 1.12 + R && lz > -.62 - R && lz < (Math.abs(lx - .36) < .95 ? 1.2 : .56) + R) return true;
  return Math.abs(x - DOCK.x) < .34 + R && z < DOCK.z + .2 + R;
}

export function vacuum(ctx, scene) {
  const { kit } = ctx, g = new THREE.Group(), body = new THREE.Group(), paint = { shell: ["#a9a5b4", .34], panel: ["#2b2734", .42], accent: ["#d7ff3e", .34], button: ["#c9c6d2", .32], gold: ["#d7ff3e", .4], chrome: ["#bdb9c8", .2, .85] };
  const shell = kit.make("vacuum", paint), brush = kit.make("sidebrush", paint, .34, .012, .27);
  body.add(shell, brush);
  const ring = mesh(new THREE.TorusGeometry(.102, .0035, 8, 48), glow("#d7ff3e", 1.4), 0, .2695, -.12), bar = mesh(new THREE.BoxGeometry(.3, .004, .01), glow("#d7ff3e", 1.2), 0, .2005, .265);
  ring.rotation.x = Math.PI / 2;
  [ring, bar].forEach(m => m.layers.set(1));
  body.add(ring, bar);
  g.add(body);
  g.position.set(DOCK.x, 0, DOCK.z + .42);
  scene.add(g);
  const dock = new THREE.Group();
  dock.add(kit.make("dock", paint));
  const led = mesh(new THREE.CircleGeometry(.018, 20), glow("#d7ff3e", 1.3), 0, .3, .057);
  led.layers.set(1);
  dock.add(led);
  dock.position.set(DOCK.x, 0, DOCK.z - .02);
  scene.add(dock);
  const ghost = new THREE.MeshBasicMaterial({ visible: false }), hit = new THREE.Mesh(new THREE.CylinderGeometry(.56, .56, .34, 24), ghost);
  hit.position.y = .15;
  hit.userData.pick = { kind: "vac" };
  hit.userData.part = { id: "body" };
  hit.layers.set(1);
  g.add(hit);

  const S = { mode: "dock", h: 0, v: 0, turn: 0, goal: 0, rest: 20 + Math.random() * 20, area: 0, power: 1, back: 0, way: [], done: null, bump: 0, tilt: 0, wait: 0 };
  const prims = [{ x: 0, y: .1, z: 0, hx: .43, hy: .1, hz: .43, yaw: 0, color: [.6, .58, .64] }, { x: DOCK.x, y: .41, z: DOCK.z - .14, hx: .31, hy: .41, hz: .17, color: [.6, .58, .64] }];
  const p = g.position;

  function choose() {
    for (let i = 0; i < 24; i++) {
      const x = -1.5 + Math.random() * 4.4, z = 2 + Math.random() * 3, a = Math.atan2(x - p.x, z - p.z);
      let free = true;
      for (let d = .3; d < 1.5 && free; d += .3) free = !blocked(p.x + Math.sin(a) * d, p.z + Math.cos(a) * d);
      if (free) return a;
    }
    return S.h + Math.PI;
  }
  function route(x, z) {
    const behind = p.z < DOCK.z + R + .3 && Math.abs(p.x - DOCK.x) > .5 && Math.abs(x - DOCK.x) < 1.2;
    return behind ? [[p.x, DOCK.z + 1.4], [x, z]] : [[x, z]];
  }
  const steer = (a, dt, rate) => { const d = wrap(a - S.h), m = clamp(d, -rate * dt, rate * dt); S.h += m; S.turn += (m / Math.max(dt, .001) - S.turn) * (1 - Math.exp(-dt * 8)); return Math.abs(d); };

  return {
    g, hits: [hit], prims, state: S, deck: DECK,
    get at() { return p; },
    get mode() { return S.mode; },
    get moving() { return S.v > .05; },
    start() { if (S.mode === "ride") return; S.mode = "clean"; S.rest = 70 + Math.random() * 50; if (Math.abs(p.x - DOCK.x) < .2 && p.z < DOCK.z + .6) { S.way = [[DOCK.x, DOCK.z + 1.5]]; S.mode = "leave"; } },
    pause() { if (S.mode === "ride") return; S.mode = S.mode === "pause" ? "clean" : "pause"; },
    home() { if (S.mode === "ride" || S.mode === "dock") return; S.mode = "home"; S.way = route(DOCK.x, DOCK.z + 1.5); },
    drive(x, z, face, done) { S.mode = "ride"; S.way = route(x, z); if (Math.abs(p.x - DOCK.x) < .2 && p.z < DOCK.z + .6) S.way.unshift([DOCK.x, DOCK.z + 1.5]); S.face = face; S.done = done; },
    free() { S.mode = "clean"; S.rest = 25; S.way = []; S.done = null; },
    beep() { S.beep = 1; },
    away() { if (S.mode === "ride" || S.mode === "dock" || p.x > .4) return; S.mode = "leave"; S.way = [[1.6, 3.6]]; S.spin = false; S.back = 0; },
    tick(T, dt, o) {
      const step = v => { S.v += (v - S.v) * (1 - Math.exp(-dt * 5)); const x = p.x + Math.sin(S.h) * S.v * dt, z = p.z + Math.cos(S.h) * S.v * dt; p.x = x; p.z = z; S.area += Math.abs(S.v) * dt * .9 / 4; };
      const follow = (speed, rate) => { const [x, z] = S.way[0], d = Math.hypot(x - p.x, z - p.z), off = steer(Math.atan2(x - p.x, z - p.z), dt, rate); step(speed * clamp(1.25 - off * 1.1, .05, 1) * clamp(d * 1.6, .3, 1)); if (d < .16) S.way.shift(); return !S.way.length; };
      const busy = S.mode !== "dock" && S.mode !== "pause";
      if (o.still) { S.v = 0; }
      else if (S.mode === "dock") { S.v = 0; S.turn *= .9; S.power = Math.min(1, S.power + dt / 60); if (!o.quiet && (S.rest -= dt) < 0) this.start(); }
      else if (S.mode === "pause") { step(0); S.turn *= .9; }
      else if (S.mode === "leave") { if (follow(.8, 2.4)) S.mode = "clean"; }
      else if (S.mode === "clean") {
        S.power = Math.max(.2, S.power - dt / 400);
        if ((S.rest -= dt) < 0 && !o.quiet) this.home();
        else if (S.back > 0) { S.back -= dt; step(-.55); if (S.back <= 0) { S.goal = choose(); S.spin = true; } }
        else if (S.spin) { step(0); if (steer(S.goal, dt, 2.2) < .04) S.spin = false; }
        else {
          S.turn *= .9;
          if (blocked(p.x + Math.sin(S.h) * .12, p.z + Math.cos(S.h) * .12)) { S.back = .34; S.v = 0; S.bump = 1; if (o.close) o.sfx("drum"); }
          else step(1);
        }
      } else if (S.mode === "home") {
        if (S.way.length) follow(1, 2.2);
        else if (steer(0, dt, 1.8) < .03) { S.h = 0; step(-.45); p.x += (DOCK.x - p.x) * (1 - Math.exp(-dt * 4)); if (p.z <= DOCK.z + .42) { p.z = DOCK.z + .42; S.mode = "dock"; S.rest = 60 + Math.random() * 60; o.close && o.sfx("click"); } }
        else step(0);
      } else if (S.mode === "ride") {
        if (S.way.length) follow(1.35, 2.1);
        else { step(0); const a = typeof S.face === "function" ? S.face() : S.face; if (a === undefined || a === null || steer(a, dt, 2) < .05) { const d = S.done; S.done = null; d?.(); } }
      }
      S.bump = Math.max(0, S.bump - dt * 5);
      S.beep = Math.max(0, (S.beep || 0) - dt * 2);
      S.tilt += (clamp(-S.turn * .02, -.05, .05) - S.tilt) * (1 - Math.exp(-dt * 8));
      g.rotation.y = S.h;
      body.rotation.set(S.bump * .03, 0, S.tilt);
      body.position.y = busy && !o.still ? Math.sin(T * 60) * .0012 : 0;
      brush.rotation.y -= (busy ? 16 : 0) * dt;
      const pulse = S.mode === "dock" ? .35 + .65 * (.5 + .5 * Math.sin(T * 1.6)) : 1, red = S.beep > 0 && T % .3 < .15;
      ring.material.color.setRGB(red ? 1.6 : .84, red ? .3 : 1, red ? .2 : .24).multiplyScalar(1.3 * pulse);
      bar.material.color.copy(ring.material.color).multiplyScalar(.8);
      led.material.color.setRGB(.84, 1, .24).multiplyScalar(S.mode === "dock" ? 1.4 * pulse : .5);
      Object.assign(prims[0], { x: p.x, z: p.z, yaw: Math.asin(Math.sin(S.h)) });
    },
    dispose() { ghost.dispose(); },
  };
}
