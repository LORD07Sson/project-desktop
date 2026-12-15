import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { canvas, tex, lit, mesh, glow, bake, dice, tagRough, shortName, DISPLAY, PIXEL } from "./night-kit.js";
import { looks } from "./night-looks.js";

const ICONS = {
  prev: x => { x.fillRect(-11, -9, 4, 18); x.beginPath(); x.moveTo(11, -10); x.lineTo(-6, 0); x.lineTo(11, 10); x.fill(); },
  play: x => { x.beginPath(); x.moveTo(-8, -11); x.lineTo(11, 0); x.lineTo(-8, 11); x.fill(); },
  next: x => { x.fillRect(7, -9, 4, 18); x.beginPath(); x.moveTo(-11, -10); x.lineTo(6, 0); x.lineTo(-11, 10); x.fill(); },
  stop: x => x.fillRect(-9, -9, 18, 18),
  rain: x => { x.beginPath(); x.arc(-5, -3, 6, 0, 7); x.arc(4, -5, 7, 0, 7); x.fill(); for (const k of [-7, 0, 7]) x.fillRect(k - 1, 5, 3, 7); },
  disc: x => { x.beginPath(); x.arc(0, 0, 11, 0, 7); x.arc(0, 0, 4, 0, 7, true); x.fill(); },
  dice: x => { x.fillRect(-10, -10, 20, 20); x.globalCompositeOperation = "destination-out"; for (const [a, b] of [[-5, -5], [5, 5], [0, 0], [5, -5], [-5, 5]]) { x.beginPath(); x.arc(a, b, 2.2, 0, 7); x.fill(); } x.globalCompositeOperation = "source-over"; },
};
function signs(sheet, list, step, key) {
  const [c, q] = canvas(list.length * step, 36);
  q.fillStyle = "#cfc6b4";
  list.forEach((n, i) => { q.save(); q.translate((i + .5) * step, 18); ICONS[n](q); q.restore(); });
  return sheet.add(list.length * step, 36, x => x.drawImage(c, 0, 0), key);
}
export const stored = (k, d) => { try { return JSON.parse(window.localStorage.getItem(k)) ?? d; } catch (_) { return d; } };
export const keep = (k, v) => { try { window.localStorage.setItem(k, JSON.stringify(v)); } catch (_) { } };

const curve = pts => new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(...p)));
const tube = (pts, r, mat, n = 40) => mesh(new THREE.TubeGeometry(curve(pts), n, r, 8), mat);

export function recorder(ctx, parent) {
  const { mats, kit } = ctx, g = new THREE.Group(), hull = new THREE.Group(), put = (geo, mat, x, y, z, p = hull) => { const m = mesh(geo, mat, x, y, z); p.add(m); return m; };
  hull.add(kit.make("recorder", { wood: ["#ffffff", .34, 0, 1.4], steel: ["#b8b2c0", .36, .5] }));
  put(new THREE.PlaneGeometry(.25, .062), mats.plate("ПЛЁНКА", "#d7ff3e"), .03, .125, .2475);
  put(new THREE.PlaneGeometry(.46, .0345), signs(mats.sheet, ["prev", "play", "next", "stop", "rain"], 96, "deck-keys"), -.346, .186, .2475);
  put(new THREE.PlaneGeometry(.13, .032), mats.plate("ГРОМКО", "#cfc6b4"), .24, .196, .2475);
  put(new THREE.PlaneGeometry(.13, .032), mats.plate("ВИНИЛ", "#cfc6b4"), .37, .196, .2475);
  const keys = [0, 1, 2, 3, 4].map(i => { const k = kit.make("rkey", { shell: [i === 3 ? "#b01c2c" : "#cfc6b4", .42] }, -.53 + i * .092, .125, .264); k.userData.part = { id: "key", i }; g.add(k); return { k, down: 0 }; });
  const dials = [.24, .36].map((x, i) => { const d = kit.make("rknob", null, x, .125, .25); d.userData.part = { id: "knob", i }; g.add(d); return d; });
  const reels = [["reel_a", -.31], ["reel_b", .31]].map(([name, px]) => {
    const r = kit.make(name, { accent: ["#3a1f14", .36], steel: ["#cfcad6", .3, .6] }, px, 1.12, .252);
    r.userData.part = { id: "reel" };
    g.add(r);
    return r;
  });
  const [v, y] = canvas(256, 150);
  y.fillStyle = "#ffe9b8";
  y.fillRect(0, 0, 256, 150);
  y.lineWidth = 6;
  y.strokeStyle = "#2a1c14";
  y.beginPath();
  y.arc(128, 150, 112, Math.PI * 1.2, Math.PI * 1.62);
  y.stroke();
  y.strokeStyle = "#e0331a";
  y.lineWidth = 12;
  y.beginPath();
  y.arc(128, 150, 112, Math.PI * 1.62, Math.PI * 1.8);
  y.stroke();
  y.fillStyle = "#2a1c14";
  y.font = `44px ${PIXEL}`;
  y.textAlign = "center";
  y.fillText("VU", 128, 118);
  const face = new THREE.MeshBasicMaterial({ map: tex(v), color: "#b3a88c" }), pin = new THREE.MeshBasicMaterial({ color: "#140d09" });
  const needles = [-.3, .3].map(px => {
    put(new THREE.PlaneGeometry(.504, .291), face, px, .425, .2495);
    const n = new THREE.Group();
    n.position.set(px, .29, .2525);
    n.add(mesh(new THREE.PlaneGeometry(.012, .23), pin, 0, .115, 0));
    g.add(n);
    return n;
  });
  const rec = mesh(new THREE.CircleGeometry(.026, 20), glow("#ff2f2f", 2.4), .52, .125, .2485);
  bake(hull);
  g.add(hull, rec);
  g.position.set(7.9, 3.42, .95);
  g.rotation.y = -.16;
  g.traverse(o => { o.userData.pick = { kind: "deck" }; });
  parent.add(g);
  return {
    g, hits: [...keys.map(k => k.k), ...dials, ...reels], push(i) { keys[i].down = 1; }, prims: [{ x: 7.9, y: 4.2, z: .95, hx: .68, hy: .78, hz: .25, yaw: -.16, color: [.3, .27, .28] }],
    tick(T, dt, beat, live, rs) {
      const held = [0, rs?.on ? .6 : 0, 0, 0, rs?.rain > .02 ? .6 : 0], e = 1 - Math.exp(-dt * 13);
      keys.forEach((q, i) => { q.down += (held[i] - q.down) * e; q.k.position.z = .264 - q.down * .022; });
      dials.forEach((d, i) => { d.rotation.z += (-((i ? rs?.crackle : rs?.volume) || 0) * 4.7 + 2.35 - d.rotation.z) * (1 - Math.exp(-dt * 18)); });
      reels.forEach((r, i) => { r.rotation.z -= dt * (live ? 2.6 : .7) * (i ? 1.25 : 1); });
      needles.forEach((n, i) => { const a = .85 - (live ? beat * 1.5 : .16 + .06 * Math.sin(T * 1.3 + i)) - i * .04; n.rotation.z += (a - n.rotation.z) * (1 - Math.exp(-dt * 14)); });
      rec.visible = T % 1.4 < .8;
    },
  };
}

export function board(ctx, parent) {
  const W = 512, H = 192, [c, x] = canvas(W, H), t = tex(c), g = new THREE.Group();
  const box = ctx.kit.make("board", { panel: ["#26222e", .42] }), face = mesh(new THREE.PlaneGeometry(2.892, 1.0845), new THREE.MeshBasicMaterial({ map: t, color: new THREE.Color(1.35, 1.35, 1.35), toneMapped: false }), 0, 0, .104);
  g.add(box, face);
  for (const s of [-1, 1]) g.add(mesh(new THREE.CylinderGeometry(.014, .014, 3, 6), ctx.mats.chrome, s * 1.2, 2.05, 0));
  g.position.set(-8.35, 7.82, 1.55);
  g.rotation.y = .22;
  g.scale.setScalar(.84);
  g.traverse(o => { o.userData.pick = { kind: "next" }; });
  const light = new THREE.PointLight("#ff5a1f", 5, 4.5, 1.7);
  light.position.set(0, -.2, 1);
  g.add(light);
  parent.add(g);
  const [m, mx] = canvas(8, 8);
  mx.fillStyle = "#000";
  mx.fillRect(0, 0, 8, 1);
  mx.fillRect(0, 4, 8, 1);
  mx.fillRect(0, 0, 1, 8);
  mx.fillRect(4, 0, 1, 8);
  const grid = x.createPattern(m, "repeat"), p2 = n => String(n).padStart(2, "0");
  let at = -1, tw = 0, text = "СЛЕДИМ ЗА ЭФИРОМ   ///   ";
  return {
    g, map: t, light, prims: [{ x: -8.35, y: 7.82, z: 1.55, kind: 2, hx: 1.22, hy: .46, hz: .1, yaw: .22, color: [.02, .02, .02] }],
    say(s) { text = `${s}   ///   `; tw = 0; },
    tick(T) {
      const f = Math.floor(T * 24);
      if (f === at) return;
      at = f;
      const d = new Date();
      x.fillStyle = "#0a0405";
      x.fillRect(0, 0, W, H);
      x.textBaseline = "alphabetic";
      x.textAlign = "left";
      x.fillStyle = "#ff5a1f";
      x.font = `700 142px ${PIXEL}`;
      x.fillText(p2(d.getHours()), 20, 108);
      x.fillText(p2(d.getMinutes()), 172, 108);
      if (d.getSeconds() % 2) x.fillText(":", 139, 102);
      x.fillStyle = "#d7ff3e";
      x.font = `600 50px ${PIXEL}`;
      x.textAlign = "right";
      x.fillText(d.toLocaleDateString("ru", { weekday: "short" }).toUpperCase(), W - 22, 54);
      x.fillText(d.toLocaleDateString("ru", { day: "numeric", month: "short" }).replace(".", "").toUpperCase(), W - 22, 106);
      x.textAlign = "left";
      x.font = `600 52px ${PIXEL}`;
      x.fillStyle = "#ffb444";
      if (!tw) tw = x.measureText(text).width;
      const o = (T * 74) % tw;
      for (let k = 0; k * tw - o < W; k++) x.fillText(text, k * tw - o, 170);
      x.fillStyle = grid;
      x.fillRect(0, 0, W, H);
      t.needsUpdate = true;
    },
  };
}

export function microphone(ctx, parent) {
  const { mats } = ctx, mic = new THREE.Group(), add = (geo, m, y = 0) => { const k = mesh(geo, m, 0, y, 0); mic.add(k); return k; };
  mic.add(ctx.kit.make("mic", { panel: ["#332e3c", .36, .5], steel: ["#cfc9d8", .28, .5] }));
  add(new THREE.TorusGeometry(.38, .026, 14, 72), glow("#d7ff3e", 2), -.44).rotation.x = Math.PI / 2;
  const [p, y] = canvas(512, 192);
  y.fillStyle = "#ff5a1f";
  y.fillRect(0, 0, 512, 192);
  y.strokeStyle = "#17121f";
  y.lineWidth = 10;
  y.strokeRect(10, 10, 492, 172);
  y.fillStyle = "#0b0810";
  y.font = `108px ${DISPLAY}`;
  y.textAlign = "center";
  y.fillText("ДАБ", 256, 134);
  const flagTex = tex(p);
  flagTex.anisotropy = 16;
  add(new THREE.CylinderGeometry(.3385, .325, .24, 48, 1, true, -.62, 1.24), lit({ map: flagTex, roughness: .46 }), -.76);
  mic.add(tube([[0, -1.62, 0], [-.2, -2.2, 0], [-1.2, -2.6, .2], [-2.8, -3.4, .6]], .06, mats.chrome));
  bake(mic);
  mic.position.set(-7.2, 2.25, 6.0);
  mic.rotation.set(.08, .48, -.16);
  mic.scale.setScalar(.74);
  parent.add(mic);
  const light = new THREE.PointLight("#a98cff", 11, 5, 1.6);
  light.position.set(-6.1, 3.3, 7.0);
  parent.add(light);
  return { mic, light, prims: [{ x: -7.2, y: 2.25, z: 6.0, kind: 1, hx: .34, color: [.3, .29, .34] }] };
}

export function spines(ctx, parent, gaps) {
  const { rnd, rr, one } = dice(4242), N = 48, o = new THREE.Object3D(), items = [], COLS = 16, CW = 128, CH = 416;
  const pal = ["#3d4659", "#9e3b33", "#c88a36", "#3b6b5c", "#59486b", "#b85a3a", "#4a5343", "#73697a", "#d6cbb8", "#2d3340"];
  const tabs = ["#9e3b33", "#3b6b5c", "#c88a36", "#4f5d75", "#6c4f7a", "#8f4f36", "#3a6e7c", "#7c3f58"];
  const arch = [["АРХ", "АРХИВ 2025"], ["ДУБ", "ДУБЛЯЖ"], ["SFX", "ЗВУК SFX"], ["СЦН", "СЦЕНАРИИ"], ["МИКС", "СВЕДЕНИЕ"], ["КАСТ", "КАСТИНГ"], ["ТЕЙК", "ТЕЙКИ"], ["РЕП", "РЕПЛИКИ"], ["МОН", "МОНТАЖ"], ["ТЗ", "ТАЙМИНГИ"], ["ЭФР", "ЭФИР"], ["ЛОГ", "ЖУРНАЛ"]];
  const papers = ["#f5efe0", "#efe7d4", "#ebe2cc", "#f2ecde"];
  const m = new THREE.InstancedMesh(ctx.kit.geometry("binder", { shell: ["#d2cec8", .72], paper: ["#ffffff", .78], chrome: ["#e8e0cf", .22, .82] }), ctx.kit.props, N);
  gaps.forEach(([x0, x1, y], group) => {
    for (let px = x0; px < x1 && items.length < N;) {
      const lean = rnd() > .84 ? rr(.08, .22) : 0, h = rr(.88, 1.07), w = rr(.84, 1.18);
      if (px + w * .07 > x1) break;
      items.push({ group, x: px, y: y + .28 * h, z: .85 + rr(-.05, .04), h, w, ry: rr(-.05, .05), lean, out: 0, was: -1, tab: one(tabs), paper: one(papers), code: arch[items.length % arch.length] });
      m.setColorAt(items.length - 1, new THREE.Color(one(pal)).multiplyScalar(.88));
      px += w * .142 + lean * .58;
    }
  });
  const [c, x] = canvas(COLS * CW, 3 * CH), map = tex(c), paper = lit({ map, color: "#f4f1eb", roughness: .84 }), base = paper.onBeforeCompile;
  map.anisotropy = 16;
  paper.onBeforeCompile = s => {
    base(s);
    s.vertexShader = s.vertexShader.replace("void main() {", "attribute float aCell;\nvoid main() {").replace("#include <uv_vertex>", "#include <uv_vertex>\nvMapUv=vec2((mod(aCell,16.)+uv.x)/16.,1.-(floor(aCell/16.)+1.-uv.y)/3.);");
  };
  paper.customProgramCacheKey = () => "night-label";
  const face = new THREE.PlaneGeometry(.0985, .324), tags = new THREE.InstancedMesh(face, paper, N);
  face.setAttribute("aCell", new THREE.InstancedBufferAttribute(Float32Array.from({ length: N }, (_, i) => i), 1));
  tags.layers.set(1);
  m.count = tags.count = items.length;
  m.userData.pick = { kind: "folder" };
  m.userData.part = { id: "folder" };
  m.onBeforeRender = tagRough;
  m.frustumCulled = tags.frustumCulled = false;
  parent.add(m, tags);
  const books = {
    mesh: m, items, pull: -1, groups: gaps.map(([x0, x1, y]) => ({ x0, x1, y })),
    prims: gaps.map(([x0, x1, y]) => ({ x: (x0 + x1) / 2, y: y + .28, z: .85, hx: (x1 - x0) / 2 + .05, hy: .28, hz: .17, color: [.24, .2, .22] })),
    name(titles) {
      items.forEach((b, i) => {
        const t = titles[i], px = i % COLS * CW, py = Math.floor(i / COLS) * CH;
        const words = (t ? shortName(t).toUpperCase() : b.code[1]).split(" ");
        const headC = t ? (t.total && t.done >= t.total ? "#a3d629" : t.done > 0 ? "#e85d35" : "#7c5ce6") : b.tab;
        x.save();
        x.beginPath();
        x.rect(px, py, CW, CH);
        x.clip();
        x.fillStyle = b.paper;
        x.fillRect(px, py, CW, CH);
        x.fillStyle = "rgba(30,22,40,.06)";
        for (let ly = 72; ly < CH - 84; ly += 22) x.fillRect(px + 12, py + ly, CW - 24, 2);
        x.strokeStyle = "rgba(24,18,32,.26)";
        x.lineWidth = 3;
        x.strokeRect(px + 5, py + 5, CW - 10, CH - 10);
        x.fillStyle = headC;
        x.fillRect(px + 6, py + 6, CW - 12, 48);
        x.fillStyle = t && t.total && t.done >= t.total ? "#14101c" : "#faf7f0";
        x.textBaseline = "middle";
        x.textAlign = "center";
        x.font = `700 28px ${PIXEL}`;
        x.fillText(t ? (t.total ? `${t.done}/${t.total}` : `К${String(i + 1).padStart(2, "0")}`) : b.code[0], px + CW / 2, py + 31);
        x.fillStyle = "#1a1424";
        x.fillRect(px + 12, py + CH - 78, CW - 24, 3);
        x.font = `700 34px ${PIXEL}`;
        x.fillText(t ? String(i + 1).padStart(2, "0") : `${String.fromCharCode(65 + (i % 6))}-${String(i % 9 + 1).padStart(2, "0")}`, px + CW / 2, py + CH - 52);
        x.fillStyle = "rgba(26,20,36,.42)";
        for (let bx = 0; bx < 16; bx++) if ((i * 7 + bx * 5) % 3) x.fillRect(px + 18 + bx * 6, py + CH - 28, (bx + i) % 2 ? 3 : 2, 14);
        x.fillStyle = "#17121f";
        x.translate(px + CW / 2, py + 56 + (CH - 134) / 2);
        x.rotate(-Math.PI / 2);
        x.font = `700 42px ${PIXEL}`;
        const lines = [""];
        words.forEach(w => { const l = `${lines.at(-1)} ${w}`.trim(); if (x.measureText(l).width > 256 && lines.at(-1)) lines.push(w); else lines[lines.length - 1] = l; });
        lines.slice(0, 2).forEach((l, k, all) => {
          let s = k === 1 && lines.length > 2 ? `${l}…` : l;
          while (x.measureText(s).width > 262 && s.length > 2) s = `${s.replace(/…$/, "").slice(0, -1)}…`;
          x.fillText(s, 0, (k - (all.length - 1) / 2) * 44);
        });
        x.restore();
      });
      map.needsUpdate = true;
    },
    tick(dt) {
      let dirty = false;
      items.forEach((b, i) => {
        b.out += ((books.pull === i ? 1 : 0) - b.out) * (1 - Math.exp(-dt * 11));
        if (Math.abs(b.out - b.was) < .0015) return;
        b.was = b.out;
        dirty = true;
        o.position.set(b.x, b.y + b.out * .03, b.z + b.out * .24);
        o.scale.set(b.w, b.h, 1);
        o.rotation.set(b.out * -.1, b.ry, b.lean * (1 - b.out * .6));
        o.updateMatrix();
        m.setMatrixAt(i, o.matrix);
        o.translateY(.06 * b.h);
        o.translateZ(.1715);
        o.updateMatrix();
        tags.setMatrixAt(i, o.matrix);
      });
      if (dirty) m.instanceMatrix.needsUpdate = tags.instanceMatrix.needsUpdate = true;
    },
  };
  books.tick(1);
  return books;
}

function radioBox({ mats, kit }) {
  const g = new THREE.Group(), skin = new THREE.Group(), hits = [];
  skin.add(kit.make("boombox", { shell: ["#97202f", .3], grille: ["#6b6478", .42, .3], panel: ["#453e52", .42] }));
  skin.add(mesh(new THREE.PlaneGeometry(.27, .0165), signs(mats.sheet, ["play", "prev", "next", "rain", "disc", "dice"], 96, "boom-keys"), 0, .114, .1745));
  const part = (o, p) => { o.userData.part = p; g.add(o); hits.push(o); return o; };
  const keys = [0, 1, 2, 3, 4, 5].map(i => ({ k: part(kit.make("bkey", { shell: [i ? "#cfc6b4" : "#b01c2c", .42] }, -.1125 + i * .045, .155, .184), { id: "key", i }), down: 0 }));
  const dials = [-1, 1].map((s, i) => part(kit.make("bknob", null, s * .505, .52, .176), { id: "knob", i }));
  const scale = mesh(new THREE.PlaneGeometry(.8, .052), new THREE.MeshBasicMaterial({ color: "#ffb45a", transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }), 0, .52, .1768);
  scale.layers.set(1);
  const needle = mesh(new THREE.BoxGeometry(.0075, .056, .005), glow("#ff3a24", 1.7), 0, .52, .18);
  part(new THREE.Mesh(new THREE.PlaneGeometry(.86, .09), new THREE.MeshBasicMaterial({ visible: false })), { id: "tune" }).position.set(0, .52, .186);
  hits.at(-1).layers.set(1);
  const hub = mats.sheet.add(64, 64, x => {
    x.translate(32, 32);
    x.fillStyle = "#17141c";
    x.beginPath();
    x.arc(0, 0, 32, 0, 7);
    x.fill();
    x.fillStyle = "#e9e2d2";
    x.beginPath();
    x.arc(0, 0, 30, 0, 7);
    x.arc(0, 0, 16, 0, 7, true);
    x.fill();
    for (let i = 0; i < 6; i++) { x.rotate(Math.PI / 3); x.fillRect(-3, 8, 6, 10); }
  }, "hub");
  const hubs = [-1, 1].map(s => { const d = new THREE.Group(); d.add(mesh(new THREE.CircleGeometry(.0225, 28), hub)); bake(d); d.position.set(s * .0495, .3085, .1835); return d; });
  bake(skin);
  g.add(skin, scale, needle, ...hubs);
  g.traverse(o => { o.userData.pick = { kind: "boom" }; });
  g.userData.keep = true;
  return {
    g, hits, tune: .5, static: 0, hand: false, push(i) { keys[i].down = 1; },
    tick(dt, beat, rs) {
      const e = 1 - Math.exp(-dt * 13), held = [rs?.on, 0, 0, rs?.rain > .02, rs?.crackle > .02, 0];
      if (!this.hand && rs) this.tune += ((rs.index + .5) / 8 - this.tune) * (1 - Math.exp(-dt * 6));
      this.static = Math.max(0, this.static - dt * 4);
      needle.position.x = -.38 + .76 * this.tune + (Math.random() - .5) * .004 * this.static;
      keys.forEach((q, i) => { q.down += ((held[i] ? .6 : 0) - q.down) * e; q.k.position.z = .184 - q.down * .014; });
      dials.forEach((d, i) => { d.rotation.z += (-((i ? rs?.rain : rs?.volume) || 0) * 4.7 + 2.35 - d.rotation.z) * (1 - Math.exp(-dt * 18)); });
      if (rs?.status === "playing") hubs.forEach((d, i) => { d.rotation.z -= dt * (i ? 1.5 : 2.3); });
      scale.material.opacity += ((rs?.on ? .42 + beat * .3 : this.hand ? .3 : 0) - scale.material.opacity) * e;
      g.scale.y = 1 + (rs?.status === "playing" ? beat * .009 : 0);
    },
  };
}

const CACTUS = "project_night_cactus";
function plant({ kit }) {
  const g = new THREE.Group(), pot = new THREE.Group(), state = { n: 0, at: 0, ...stored(CACTUS, {}) };
  const body = kit.make("cactus", { shell: ["#43a05c", .6], accent: ["#b5552c", .72], rubber: ["#3a271b", .95] });
  body.userData.part = { id: "cactus" };
  const soil = mesh(new THREE.CircleGeometry(.163, 36), new THREE.MeshBasicMaterial({ color: "#0c0603", transparent: true, opacity: 0, depthWrite: false }), 0, .2262, 0);
  soil.rotation.x = -Math.PI / 2;
  soil.layers.set(1);
  const up = new THREE.Vector3(0, 1, 0), blooms = [[0, .728, .012, .04, 1, .3, 1.05], [-.188, .566, .01, -.2, 1, .2, 1.1], [.17, .617, .015, .25, 1, .15, 1.05], [.06, .56, .075, .7, .5, .9, .95], [-.055, .44, .08, -.6, .35, .9, .85]].map(([x, y, z, a, b, c, s], i) => {
    const f = kit.make("flower", { button: [["#ff6fa5", "#ffd0a8", "#ff8ac0", "#ff5f8f", "#ffb0d0"][i], .5], gold: ["#ffd24a", .4] }, x, y, z);
    f.quaternion.setFromUnitVectors(up, new THREE.Vector3(a, b, c).normalize());
    pot.add(f);
    return { f, s, k: 0 };
  });
  const DROPS = 110, rain = new THREE.InstancedMesh(new THREE.SphereGeometry(.0075, 10, 8), new THREE.MeshStandardMaterial({ color: "#bfe4ff", roughness: .05, metalness: .1, emissive: "#3d7fb0", emissiveIntensity: .5 }), DROPS), o = new THREE.Object3D(), { rnd } = dice(91);
  const fall = Array.from({ length: DROPS }, (_, i) => ({ t: i / DROPS * 1.5, x: (rnd() - .5) * .2, z: .06 + (rnd() - .5) * .16 }));
  rain.frustumCulled = false;
  rain.visible = false;
  rain.layers.set(1);
  pot.add(body, soil);
  g.add(pot, rain);
  g.traverse(q => { q.userData.pick = { kind: "cactus" }; });
  g.userData.keep = true;
  let pour = 0, wob = 0, turn = 0;
  const api = {
    g, hits: [body], spin: 0,
    get hours() { return state.at ? (Date.now() - state.at) / 36e5 : null; },
    get wet() { return state.at ? Math.max(0, 1 - this.hours / 72) : 0; },
    get open() { return Math.max(1, Math.min(blooms.length, state.n)); },
    shake() { wob = 1; },
    water() {
      if (pour > 0) return false;
      state.n = Math.min(blooms.length, (state.n || 0) + 1);
      state.at = Date.now();
      keep(CACTUS, state);
      pour = 2.1;
      return true;
    },
    tick(T, dt) {
      turn += (api.spin - turn) * (1 - Math.exp(-dt * 9));
      wob = Math.max(0, wob - dt * 2.2);
      pot.rotation.set(Math.sin(T * 31) * .03 * wob, turn, Math.cos(T * 27) * .035 * wob);
      pour = Math.max(0, pour - dt);
      rain.visible = pour > 0;
      const wet = api.wet;
      soil.material.opacity += (wet * .55 - soil.material.opacity) * (1 - Math.exp(-dt * 2));
      blooms.forEach((b, i) => {
        const goal = i >= api.open ? 0 : wet < .12 ? .34 : 1;
        b.k += (goal - b.k) * (1 - Math.exp(-dt * 1.7));
        b.f.visible = b.k > .02;
        b.f.scale.setScalar(Math.max(.001, b.s * b.k * (1 + Math.sin(T * 1.3 + i) * .012)));
      });
      if (!rain.visible) return;
      const at = 2.1 - pour;
      fall.forEach((d, i) => {
        const t = at - d.t, y = 1.02 - t * t * 4.6;
        o.position.set(d.x, y, d.z);
        o.scale.set(1, 1.9, 1).multiplyScalar(t > 0 && y > .22 ? 1 : 0);
        o.updateMatrix();
        rain.setMatrixAt(i, o.matrix);
      });
      rain.instanceMatrix.needsUpdate = true;
    },
  };
  return api;
}

export function clutter(ctx, tvs) {
  const { mats, kit } = ctx, g = new THREE.Group(), prims = [], { rr, one } = dice(909);
  const add = (geo, mat, x, y, z, p = g) => { const m = mesh(geo, mat, x, y, z); p.add(m); return m; };
  const block = (x, y, z, hx, hy, hz, color, yaw = 0) => prims.push({ x, y, z, hx, hy, hz, yaw, color });
  const top = i => { const v = tvs.find(a => a.tile === i); return v && { x: v.g.position.x, y: v.g.position.y + v.H / 2 + .012, z: v.g.position.z, yaw: v.base, W: v.W }; };
  const clocks = [];
  const vcr = (p, dx = 0) => {
    const k = new THREE.Group();
    k.position.set(p.x + dx, p.y, p.z + .25);
    k.rotation.y = p.yaw + .03;
    k.add(kit.make("vcr", { shell: ["#3d3848", .36], panel: ["#393345", .4] }));
    add(new THREE.PlaneGeometry(.26, .05), mats.plate("ВИДЕО", "#cfc6b4"), -.45, .178, .4895, k);
    const [c, x] = canvas(256, 96);
    x.fillStyle = "#031610";
    x.fillRect(0, 0, 256, 96);
    x.strokeStyle = "rgba(57,255,176,.22)";
    x.lineWidth = 3;
    x.strokeRect(4, 4, 248, 88);
    x.fillStyle = "#ff4438";
    x.beginPath();
    x.arc(28, 24, 7, 0, Math.PI * 2);
    x.fill();
    x.fillStyle = "#39ffb0";
    x.font = `700 18px ${PIXEL}`;
    x.textAlign = "left";
    x.fillText("REC  Hi-Fi", 42, 30);
    x.textAlign = "right";
    x.fillText("SP", 238, 30);
    x.font = `700 54px ${PIXEL}`;
    x.textAlign = "center";
    x.fillText("12:00", 128, 80);
    const led = mesh(new THREE.PlaneGeometry(.262, .092), new THREE.MeshBasicMaterial({ map: tex(c), color: new THREE.Color(1.45, 1.45, 1.45), toneMapped: false }), .22, .172, .486);
    led.userData.keep = true;
    k.add(led);
    clocks.push(led);
    g.add(k);
    block(p.x + dx, p.y + .14, p.z + .25, .75, .125, .47, [.04, .035, .045], p.yaw);
    return p.y + .265;
  };
  const vhsDesigns = [
    ["#d93829", "#f4ecd8", "E-180", "ДУБЛЯЖ · 01"],
    ["#2f62b8", "#f0ece0", "Hi-Fi", "ЭФИР · МАСТЕР"],
    ["#d49b2a", "#f5efe0", "PRO", "АРХИВ · 2025"],
    ["#2f8f6b", "#eee8d6", "E-240", "СВЕДЕНИЕ · 04"],
    ["#7b46b8", "#f3edf7", "SHG", "ТЕЙК · БЭКАП"],
    ["#c95c2b", "#f4ead8", "VHS", "РЕЗЕРВ · 09"],
  ];
  const vhsLabels = vhsDesigns.map(([col, bg, tag, txt], idx) => mats.sheet.add(512, 96, q => {
    q.fillStyle = "#18141f";
    q.fillRect(0, 0, 512, 96);
    q.fillStyle = bg;
    q.fillRect(14, 10, 484, 76);
    q.fillStyle = col;
    q.fillRect(14, 10, 108, 76);
    q.fillRect(122, 68, 376, 18);
    q.fillStyle = "#faf7f0";
    q.font = `700 30px ${PIXEL}`;
    q.textAlign = "center";
    q.textBaseline = "middle";
    q.fillText(tag, 68, 49);
    q.fillStyle = "#17121f";
    q.font = `700 32px ${PIXEL}`;
    q.textAlign = "left";
    q.fillText(txt, 140, 42);
    q.fillStyle = "rgba(255,255,255,.85)";
    q.font = `700 14px ${PIXEL}`;
    q.textAlign = "right";
    q.fillText("VHS STEREO", 488, 77);
  }, `tape-${idx}`));
  let tapeIdx = 0;
  const tapes = (x, y, z, n) => {
    for (let i = 0; i < n; i++) {
      const b = new THREE.Group();
      b.position.set(x + rr(-.03, .03), y + .065 + i * .125, z + rr(-.04, .04));
      b.rotation.y = rr(-.22, .22);
      b.add(kit.make("vhs", { shell: [one(["#2d2838", "#1d1a24", "#3d3354", "#362f3e"]), .42] }));
      add(new THREE.PlaneGeometry(.483, .071), vhsLabels[tapeIdx++ % vhsLabels.length], 0, 0, .1775, b);
      g.add(b);
    }
    block(x, y + n * .0625, z, .3, n * .0625, .18, [.05, .045, .06]);
  };
  const out = { g, prims, boom: null, cactus: null, console: null, pad: null, held: 0, lean: 0, mug: null };
  const t2 = top(2), t5 = top(5), t6 = top(6), t10 = top(10), t11 = top(11), t4 = top(4), t1 = top(1);
  if (t2) vcr(t2, -.4);
  if (t5) tapes(t5.x + .15, vcr(t5, -.1), t5.z + .25, 3);
  if (t10) {
    tapes(t10.x - .55, t10.y, t10.z + .3, 5);
    const b = out.boom = radioBox(ctx);
    b.g.position.set(t10.x + .5, t10.y, t10.z + .2);
    b.g.rotation.y = -.14;
    g.add(b.g);
    block(t10.x + .5, t10.y + .32, t10.z + .2, .6, .31, .17, [.3, .03, .05], -.14);
  }
  if (t6) {
    const k = new THREE.Group();
    k.position.set(t6.x - .1, t6.y, t6.z + .3);
    k.rotation.y = .1;
    k.add(kit.make("console"));
    add(new THREE.PlaneGeometry(.35, .105), mats.plate("ДУБЛЁР 2", "#f6f2ff", "#6a2fe0"), 0, .285, .0, k);
    const cord = tube([[.28, .06, .34], [.3, .05, .5], [.38, -.12, .78], [.6, -.9, .9], [.56, -1.3, .9], [.472, -1.43, .9]], .012, mats.rubber, 60);
    const pad = kit.make("pad", null, .5, -1.56, .9);
    pad.rotation.z = .22;
    bake(k);
    k.add(pad, cord);
    let grip = 0;
    out.grab = (dt, T) => {
      grip += (out.held - grip) * (1 - Math.exp(-dt * 6));
      pad.position.set(.5 + grip * .5, -1.56 - grip * .16, .9 + grip * .12 + Math.sin(T * 1.7) * .006 * grip);
      pad.rotation.set(-.35 * grip, 0, pad.rotation.z + (.22 - grip * .3 + out.lean * .13 * grip - pad.rotation.z) * (1 - Math.exp(-dt * 14)));
      cord.visible = grip < .05;
    };
    k.traverse(o => { o.userData.pick = { kind: "console" }; });
    k.userData.keep = true;
    out.console = k;
    out.pad = pad;
    g.add(k);
    block(t6.x - .1, t6.y + .1, t6.z + .3, .52, .1, .35, [.6, .55, .45], .1);
  }
  if (t11) {
    const pot = out.cactus = plant(ctx);
    pot.g.position.set(t11.x + .65, t11.y + .014, t11.z + .3);
    pot.g.scale.setScalar(.86);
    g.add(pot.g);
    prims.push({ x: t11.x + .65, y: t11.y + .3, z: t11.z + .3, kind: 1, hx: .2, color: [.06, .2, .08] });
    tapes(t11.x - .5, t11.y, t11.z + .3, 4);
  }
  if (t4) for (let i = 0; i < 4; i++) add(new RoundedBoxGeometry(.9 - i * .05, .045, .62, 1, .008), i % 2 ? mats.violet : mats.paper, t4.x - .2 + rr(-.04, .04), t4.y + .024 + i * .05, t4.z + .3).rotation.y = rr(-.15, .15);
  if (t1 && !tvs.find(a => a.tile === 1).sign) tapes(t1.x, t1.y, t1.z + .3, 2);

  const [sc, sx] = canvas(256, 360);
  sx.fillStyle = "#efe9da";
  sx.fillRect(0, 0, 256, 360);
  sx.fillStyle = "#17121f";
  sx.font = `26px ${DISPLAY}`;
  sx.fillText("СЦЕНА 12", 24, 46);
  for (let i = 0; i < 13; i++) {
    if (i % 4 === 1) { sx.fillStyle = "#d7ff3e"; sx.fillRect(20, 68 + i * 21, 150 + (i * 37) % 60, 17); }
    sx.fillStyle = "#4a4356";
    sx.fillRect(24 + (i % 3 ? 22 : 0), 73 + i * 21, 120 + (i * 53) % 80, 6);
  }
  const page = mats.sheet.add(256, 360, z => z.drawImage(sc, 0, 0), "page");
  for (const [x, z, a] of [[3.2, 4.1, -.7], [3.75, 3.8, .3]]) {
    const p = add(new THREE.PlaneGeometry(.62, .86), page, x, .012 + rr(0, .006), z);
    p.rotation.set(-Math.PI / 2, 0, a);
  }
  g.add(tube([[-9, .03, 1.6], [-5, .03, 1.75], [-2.2, .03, 1.5], [.8, .03, 1.42], [3.6, .03, 1.7], [6.4, .03, 2.1], [10, .03, 1.8]], .035, mats.rubber, 120));
  g.add(tube([[7.4, .03, 8], [6.3, .03, 5.2], [6.6, .03, 3.6], [5.6, .03, 2.4], [5.2, .03, 1.4]], .028, mats.red, 90));
  const phones = kit.make("phones", { gold: ["#bd7d2c", .3, .6] });
  phones.position.set(-8.66, 4.42, 1.42);
  phones.rotation.y = .5;
  g.add(phones);
  add(new THREE.CylinderGeometry(.022, .022, .3, 10), mats.chrome, -8.64, 5.1, 1.32).rotation.x = Math.PI / 2;
  const mug = kit.make("mug", { accent: ["#1d0d06", .1], panel: ["#ff5a1f", .42] });
  mug.position.set(5.02, 6.2, 1.02);
  mug.rotation.y = -.5;
  mug.userData.keep = true;
  mug.userData.pick = { kind: "mug" };
  g.add(mug);
  out.mug = { g: mug, t: 9, left: 4 };
  bake(g);
  out.tick = (T, dt, beat, rs) => {
    clocks.forEach(c => { c.visible = T % 1.2 < .75; });
    out.boom?.tick(dt, beat, rs);
    out.grab?.(dt, T);
    out.cactus?.tick(T, dt);
    const m = out.mug, k = Math.max(0, Math.sin(Math.min(1, (m.t += dt) / .9) * Math.PI));
    mug.position.set(5.02, 6.2 + k * .3, 1.02 + k * .25);
    mug.rotation.set(k * .75, -.5, 0);
  };
  return out;
}

const BULB_VS = "varying vec3 vN,vV,vC;void main(){vec4 p=modelViewMatrix*instanceMatrix*vec4(position,1.);vN=normalize(normalMatrix*normal);vV=normalize(-p.xyz);vC=instanceColor;gl_Position=projectionMatrix*p;}";
const BULB_FS = "varying vec3 vN,vV,vC;void main(){vec3 n=normalize(vN);float f=clamp(dot(n,normalize(vV)),0.,1.),k=max(vC.r,max(vC.g,vC.b));vec3 c=vC*(.35+.75*f*f)+vec3(min(k,1.6)*.32)*pow(f,5.)+vec3(.5)*smoothstep(.93,.985,dot(n,normalize(vec3(-.4,.6,.7))))+vC*.35*pow(1.-f,2.);gl_FragColor=vec4(c,1.);}";
export const ROWS = [6.14, 3.36];
export const strand = y => Array.from({ length: 65 }, (_, i) => [-8.6 + i * .26875, y - Math.abs(Math.sin(i / 64 * Math.PI * 8)) * .2, 1.36]);
export function garland(ctx, parent) {
  const colors = looks(ctx.season).bulbs;
  if (!colors) return null;
  const MODES = ["бегущие огни", "горит вся", "мерцает", "погашена"];
  let mode = stored("project_night_garland", 0) % 4;
  const pts = [], wires = new THREE.Group();
  for (const y of ROWS) {
    const c = strand(y);
    wires.add(tube(c, .009, ctx.mats.rubber, 200));
    for (let i = 1; i < 64; i += 2) pts.push([...c[i], colors[(i >> 1) % colors.length]]);
  }
  bake(wires);
  const m = new THREE.InstancedMesh(new THREE.SphereGeometry(.04, 24, 18).scale(1, 1.22, 1), new THREE.ShaderMaterial({ vertexShader: BULB_VS, fragmentShader: BULB_FS, toneMapped: false }), pts.length), o = new THREE.Object3D(), base = pts.map(p => new THREE.Color(p[3])), k = new THREE.Color();
  pts.forEach((p, i) => { o.position.set(p[0], p[1] - .05, p[2]); o.updateMatrix(); m.setMatrixAt(i, o.matrix); m.setColorAt(i, base[i]); });
  for (const y of [6.02, 3.24]) {
    const h = new THREE.Mesh(new THREE.BoxGeometry(17.2, .14, .04), new THREE.MeshBasicMaterial({ visible: false }));
    h.position.set(0, y, 1.37);
    h.userData.pick = { kind: "garland" };
    h.layers.set(1);
    parent.add(h);
  }
  const all = new THREE.Group();
  all.add(wires, m);
  parent.add(all);
  let at = -1;
  return { all, get mode() { return MODES[mode]; }, next() { mode = (mode + 1) % 4; at = -1; keep("project_night_garland", mode); }, tick(T) {
    const f = Math.floor(T * 2.2);
    if (f === at) return;
    at = f;
    base.forEach((b, i) => m.setColorAt(i, k.copy(b).multiplyScalar(mode === 3 ? .07 : mode === 1 ? 1.3 : mode === 2 ? .28 + 1.75 * Math.abs(Math.sin(i * 12.9 + f * .7)) ** 3 : (i + f) % 3 ? .42 : 1.85)));
    m.instanceColor.needsUpdate = true;
  } };
}
