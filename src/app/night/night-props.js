import * as THREE from "three";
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
  const peaks = [-.52, .52].map(px => { const m = mesh(new THREE.CircleGeometry(.009, 14), glow("#ff3b2f", 1.8), px, .572, .2545); g.add(m); return m; });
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
      peaks.forEach((pk, i) => { pk.visible = live ? beat > (.55 + i * .12) : T % 3.2 < .18; });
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
  const { mats, kit } = ctx, g = new THREE.Group(), prims = [], own = [], lights = [], { rr, one } = dice(909);
  const track = x => { own.push(x); return x; };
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
    const vfdTex = track(tex(c));
    const vfdMat = track(new THREE.MeshBasicMaterial({ map: vfdTex, color: new THREE.Color(1.45, 1.45, 1.45), toneMapped: false }));
    const led = mesh(new THREE.PlaneGeometry(.262, .092), vfdMat, .22, .172, .486);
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
  const out = { g, prims, lights, boom: null, cactus: null, console: null, pad: null, held: 0, lean: 0, mug: null };
  const t1 = top(1), t2 = top(2), t4 = top(4), t5 = top(5), t6 = top(6), t8 = top(8), t10 = top(10), t11 = top(11);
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
  const SEAS = {
    winter: {
      slate: ["ЗИМНИЙ ЭФИР · СНЕГ", "12", "26", "ТЕПЛО И ЛАМПОВО"],
      lamp: ["#1e5e46", "#ffd98c", "#ffbe66"],
      lava: ["#123b5e", "#1e6e99", "#38e8ff", "#a6f0ff", "#48d8ff"],
      fig: ["#dce8f5", "#2b3852", "#d92638", "#38f0ff", "winter"],
      cans: ["#c92232", "#2b8ad6"],
      mug: ["#d92638", "#2d140a", "#f0e8dc"],
    },
    spring: {
      slate: ["ВЕСЕННИЙ ЭФИР · САКУРА", "03", "08", "ЦВЕТЁТ И ПАХНЕТ"],
      lamp: ["#b84b76", "#ffe4cf", "#ffb8cc"],
      lava: ["#5c1d45", "#99286e", "#ff7eb9", "#ffd0e8", "#ff78bc"],
      fig: ["#f5dce8", "#42324d", "#ff6ea6", "#ff8ac0", "spring"],
      cans: ["#eb5b8c", "#4aa862"],
      mug: ["#eb5b8c", "#355e2c", "#d9f0d0"],
    },
    summer: {
      slate: ["ЛЕТНИЙ ЭФИР · ЖАРА", "07", "15", "ПЛЯЖ И ВИНИЛ"],
      lamp: ["#1d7c8a", "#fff0b5", "#ffd470"],
      lava: ["#5e2412", "#a84418", "#ff9c2a", "#39ffd8", "#ff8c3a"],
      fig: ["#d8f0ec", "#244858", "#ff6a2b", "#39ffd8", "summer"],
      cans: ["#ff841f", "#1fc2b8"],
      mug: ["#22a8b5", "#3d1e0c", "#f5e8d0"],
    },
    autumn: {
      slate: ["ОСЕННИЙ ЭФИР · ДОЖДЬ", "10", "04", "ЛИСТОПАД И КАКАО"],
      lamp: ["#8f4420", "#ffb866", "#ff8c38"],
      lava: ["#541e0c", "#993c14", "#ff6a1c", "#ffcf48", "#ff7a28"],
      fig: ["#ede0c8", "#453028", "#d9521e", "#ffb84d", "autumn"],
      cans: ["#d9521e", "#b5852a"],
      mug: ["#d96a1e", "#2b1208", "#e8cba8"],
    },
    halloween: {
      slate: ["ЖУТКИЙ ЭФИР · НОЧЬ", "13", "66", "БУУ! СВЕТ ВЫКЛЮЧЕН"],
      lamp: ["#43225e", "#d69eff", "#a85cff"],
      lava: ["#2a0e4a", "#521a8f", "#63ff3a", "#c24dff", "#9a4dff"],
      fig: ["#2d2240", "#1a1426", "#ff6e1a", "#ff7a1c", "halloween"],
      cans: ["#52c928", "#7232c9"],
      mug: ["#7a38c9", "#1d3d14", "#8cff66"],
    },
  }[ctx.season] || {
    slate: ["НОЧНОЙ ЭФИР · Hi-Fi", "12", "04", "РЕЖ: ЛОРД  ///  ЗВУК: ОК"],
    lamp: ["#2d5e58", "#ffe096", "#ffbe66"],
    lava: ["#3d1258", "#5e157a", "#ff4fd8", "#ff7a36", "#ff52c2"],
    fig: ["#e4dcc8", "#342e44", "#ff5a1f", "#39ffb0", "default"],
    cans: ["#d93226", "#25b3a6"],
    mug: ["#ff5a1f", "#1d0d06", "#d9b991"],
  };
  if (t4) {
    const sc = kit.make("script_stack", { wood: ["#a67346", .5, 0, 1.3], paper: ["#f3ecda", .82], accent: ["#d7ff3e", .38] }, t4.x - .22, t4.y, t4.z + .38, 1.15);
    sc.rotation.y = -.14;
    g.add(sc);
    const c1 = kit.make("can", { shell: [SEAS.cans[0], .24, .55], accent: ["#f2ead8", .36], gold: ["#e0aa3e", .24, .82] }, t4.x + .44, t4.y, t4.z + .4, .95);
    c1.rotation.y = .45;
    g.add(c1);
    block(t4.x - .22, t4.y + .07, t4.z + .38, .4, .07, .3, [.6, .55, .48], -.14);
  }
  if (t8) {
    const cl = new THREE.Group();
    cl.position.set(t8.x - .54, t8.y, t8.z + .24);
    cl.rotation.y = .18;
    cl.scale.setScalar(1.04);
    cl.add(kit.make("clapper", { black: ["#1b1724", .48], wood: ["#9e6c44", .46, 0, 1.2], paper: ["#f2ece0", .72] }));
    const [cc, cx] = canvas(384, 272);
    cx.fillStyle = "#17131e";
    cx.fillRect(0, 0, 384, 272);
    cx.strokeStyle = "#e8e0cf";
    cx.lineWidth = 4;
    cx.strokeRect(12, 12, 360, 248);
    cx.beginPath();
    cx.moveTo(12, 72);
    cx.lineTo(372, 72);
    cx.moveTo(12, 152);
    cx.lineTo(372, 152);
    cx.moveTo(192, 72);
    cx.lineTo(192, 152);
    cx.stroke();
    cx.fillStyle = "#d7ff3e";
    cx.font = `700 32px ${PIXEL}`;
    cx.textAlign = "center";
    cx.fillText("ПРОЕКТ · ДУБЛЯЖ", 192, 52);
    cx.fillStyle = "#f2ece0";
    cx.font = `700 22px ${PIXEL}`;
    cx.fillText("СЦЕНА", 102, 102);
    cx.fillText("ДУБЛЬ", 282, 102);
    cx.font = `700 38px ${PIXEL}`;
    cx.fillText(SEAS.slate[1], 102, 140);
    cx.fillText(SEAS.slate[2], 282, 140);
    cx.fillStyle = "#ffb444";
    cx.font = `700 22px ${PIXEL}`;
    cx.fillText(SEAS.slate[0], 192, 204);
    cx.fillStyle = "rgba(242,236,224,.75)";
    cx.font = `700 18px ${PIXEL}`;
    cx.fillText(SEAS.slate[3], 192, 242);
    const slateTex = track(tex(cc)), slateMat = track(lit({ map: slateTex, roughness: .62 }));
    const slate = mesh(new THREE.PlaneGeometry(.56, .38), slateMat, 0, .248, .0185);
    slate.rotation.x = -.14;
    cl.add(slate);
    g.add(cl);
    block(t8.x - .54, t8.y + .28, t8.z + .24, .34, .28, .08, [.05, .04, .06], .18);

    const dl = new THREE.Group();
    dl.userData.keep = true;
    dl.position.set(t8.x + .58, t8.y, t8.z + .16);
    dl.rotation.y = -2.55;
    dl.scale.setScalar(.96);
    dl.add(kit.make("lamp", { shell: [SEAS.lamp[0], .32], gold: ["#d4a046", .24, .82], steel: ["#bcb6c4", .28, .7] }));
    const bulb = mesh(new THREE.SphereGeometry(.052, 16, 12), track(glow(SEAS.lamp[1], 2.4)), .29, .65, 0);
    bulb.userData.keep = true;
    dl.add(bulb);
    const dlLight = new THREE.PointLight(SEAS.lamp[2], 3.6, 3.4, 1.7);
    dlLight.position.set(.36, .58, .12);
    dl.add(dlLight);
    lights.push(dlLight);
    g.add(dl);
    block(t8.x + .58, t8.y + .36, t8.z + .16, .22, .36, .18, [.14, .28, .26], -2.55);
  }
  if (t1 && !tvs.find(a => a.tile === 1).sign) tapes(t1.x, t1.y, t1.z + .3, 2);

  const mix = new THREE.Group();
  mix.userData.keep = true;
  mix.position.set(-3.74, 3.44, 1.12);
  mix.rotation.set(.22, .08, 0);
  mix.scale.setScalar(.9);
  mix.add(kit.make("mixer", { panel: ["#2e293a", .38], wood: ["#b57c4e", .4, 0, 1.3], accent: [SEAS.fig[2], .36] }));
  const vuBars = [], vuMats = [track(glow("#39ff88", 1.8)), track(glow("#ffb444", 1.8)), track(glow("#ff3b3b", 1.8))];
  for (let ch = 0; ch < 2; ch++) for (let k = 0; k < 6; k++) {
    const seg = mesh(new THREE.BoxGeometry(.028, .006, .016), vuMats[k > 4 ? 2 : k > 3 ? 1 : 0], .216 + ch * .048, .162 - k * .0026, -.045 - k * .022);
    seg.rotation.x = .12;
    seg.userData.keep = true;
    mix.add(seg);
    vuBars.push({ seg, ch, k });
  }
  g.add(mix);
  block(-3.74, 3.5, .98, .3, .09, .22, [.14, .12, .18], .08);

  const lavaG = new THREE.Group();
  lavaG.userData.keep = true;
  lavaG.position.set(-4.18, 6.2, .96);
  lavaG.scale.setScalar(1.08);
  lavaG.add(kit.make("lava", { chrome: ["#e0dce8", .14, .88], gold: ["#d8a54a", .24, .84] }));
  const lavaGlass = mesh(new THREE.CylinderGeometry(.074, .112, .41, 24), track(new THREE.MeshPhysicalMaterial({ color: SEAS.lava[0], emissive: SEAS.lava[1], emissiveIntensity: .65, roughness: .1, metalness: .05, transparent: true, opacity: .62, depthWrite: false })), 0, .445, 0);
  lavaGlass.userData.keep = true;
  lavaG.add(lavaGlass);
  const blobMats = [track(glow(SEAS.lava[3], 1.9)), track(glow(SEAS.lava[2], 1.9))];
  const blobs = Array.from({ length: 5 }, (_, i) => {
    const b = mesh(new THREE.SphereGeometry(.028 + (i % 3) * .009, 14, 12), blobMats[i % 2], (i % 2 ? 1 : -1) * .022, .32 + i * .06, (i - 2) * .01);
    b.userData.keep = true;
    lavaG.add(b);
    return { b, ph: i * 1.45, sp: .38 + i * .08, rx: (i % 2 ? 1 : -1) * (.016 + (i % 3) * .008) };
  });
  const lavaLight = new THREE.PointLight(SEAS.lava[4], 2.5, 2.6, 1.8);
  lavaLight.position.set(0, .46, .24);
  lavaG.add(lavaLight);
  lights.push(lavaLight);
  g.add(lavaG);
  block(-4.18, 6.62, .96, .13, .42, .13, [.45, .14, .36]);

  const fig = new THREE.Group();
  fig.userData.keep = true;
  fig.position.set(-.86, 6.2, .98);
  fig.rotation.y = .16;
  fig.scale.setScalar(1.06);
  fig.add(kit.make("figurine", { shell: [SEAS.fig[0], .36], panel: [SEAS.fig[1], .4], accent: [SEAS.fig[2], .36], gold: ["#e0aa3e", .24, .82] }));
  if (SEAS.fig[4] === "winter") {
    const scf = mesh(new THREE.TorusGeometry(.055, .016, 10, 22), track(lit({ color: "#c92232", roughness: .75 })), 0, .245, 0);
    scf.rotation.x = Math.PI / 2;
    fig.add(scf);
  }
  const [fc, fx] = canvas(128, 96), figTex = track(tex(fc));
  const drawFace = shut => {
    fx.fillStyle = SEAS.fig[4] === "halloween" ? "#160902" : "#0b1a16";
    fx.fillRect(0, 0, 128, 96);
    fx.strokeStyle = SEAS.fig[3];
    fx.fillStyle = SEAS.fig[3];
    fx.lineWidth = 7;
    fx.lineCap = "round";
    if (SEAS.fig[4] === "summer" && !shut) {
      fx.fillRect(20, 32, 36, 22);
      fx.fillRect(72, 32, 36, 22);
      fx.fillRect(54, 38, 20, 8);
    } else if (SEAS.fig[4] === "halloween") {
      for (const ex of [38, 90]) {
        fx.beginPath();
        fx.moveTo(ex, 28);
        fx.lineTo(ex - 14, 52);
        fx.lineTo(ex + 14, 52);
        fx.closePath();
        fx.fill();
      }
    } else {
      for (const ex of [38, 90]) {
        fx.beginPath();
        if (shut) { fx.moveTo(ex - 12, 46); fx.lineTo(ex + 12, 46); } else if (SEAS.fig[4] === "autumn") { fx.arc(ex, 42, 11, .12 * Math.PI, .88 * Math.PI); } else { fx.arc(ex, 48, 12, Math.PI * 1.12, Math.PI * 1.88); }
        fx.stroke();
      }
    }
    fx.beginPath();
    if (SEAS.fig[4] === "halloween") {
      fx.moveTo(32, 68);
      for (let i = 1; i <= 6; i++) fx.lineTo(32 + i * 10.6, i % 2 ? 78 : 66);
    } else fx.arc(64, 58, 10, .15 * Math.PI, .85 * Math.PI);
    fx.stroke();
    figTex.needsUpdate = true;
  };
  drawFace(false);
  const figScr = mesh(new THREE.PlaneGeometry(.206, .15), track(new THREE.MeshBasicMaterial({ map: figTex, color: new THREE.Color(1.3, 1.3, 1.3), toneMapped: false })), 0, .368, .098);
  figScr.userData.keep = true;
  fig.add(figScr);
  g.add(fig);
  block(-.86, 6.48, .98, .16, .28, .14, [.55, .5, .42], .16);

  const spLedMat = track(glow("#39ff88", 2.2));
  const speakers = [[-5.08, .34, .96, .14], [5.18, .34, .96, -.14]].map(([sx, sy, sz, ry]) => {
    const sp = new THREE.Group();
    sp.userData.keep = true;
    sp.position.set(sx, sy, sz);
    sp.rotation.y = ry;
    sp.add(kit.make("speaker", { panel: ["#23202c", .44], wood: ["#8f5d38", .42, 0, 1.4], paper: ["#f0ece2", .72] }));
    const led = mesh(new THREE.CircleGeometry(.008, 12), spLedMat, -.13, .57, .197);
    led.userData.keep = true;
    sp.add(led);
    g.add(sp);
    block(sx, sy + .32, sz, .22, .32, .19, [.12, .1, .14], ry);
    return sp;
  });

  const c2 = kit.make("can", { shell: [SEAS.cans[1], .24, .55], accent: ["#f5efe2", .38], gold: ["#e0aa3e", .24, .82] }, .14, 3.42, 1.02, .95);
  c2.rotation.y = -.55;
  g.add(c2);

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
  const mug = kit.make("mug", { accent: [SEAS.mug[1], .1], panel: [SEAS.mug[0], .42], wood: ["#a46c42", .5, 0, 1.3], paper: [SEAS.mug[2], .65] });
  mug.position.set(5.02, 6.2, 1.02);
  mug.rotation.y = -.5;
  mug.userData.keep = true;
  mug.userData.pick = { kind: "mug" };
  g.add(mug);
  const [stC, stX] = canvas(64, 64), stG = stX.createRadialGradient(32, 32, 2, 32, 32, 30);
  stG.addColorStop(0, "rgba(255,248,236,.55)");
  stG.addColorStop(.5, "rgba(255,245,232,.2)");
  stG.addColorStop(1, "rgba(255,245,232,0)");
  stX.fillStyle = stG;
  stX.fillRect(0, 0, 64, 64);
  const stMap = track(tex(stC)), steam = Array.from({ length: 5 }, (_, i) => {
    const s = new THREE.Sprite(track(new THREE.SpriteMaterial({ map: stMap, transparent: true, opacity: .25, depthWrite: false, toneMapped: false })));
    s.userData.keep = true;
    s.layers.set(1);
    g.add(s);
    return { s, ph: i / 5 };
  });
  out.mug = { g: mug, t: 9, left: 4 };
  bake(g);
  let wasShut = false;
  out.dispose = () => { own.forEach(x => x.dispose?.()); own.length = 0; };
  out.tick = (T, dt, beat, rs, dark = 0) => {
    clocks.forEach(c => { c.visible = T % 1.2 < .75; });
    out.boom?.tick(dt, beat, rs);
    out.grab?.(dt, T);
    out.cactus?.tick(T, dt);
    const m = out.mug, k = Math.max(0, Math.sin(Math.min(1, (m.t += dt) / .9) * Math.PI));
    mug.position.set(5.02, 6.2 + k * .3, 1.02 + k * .25);
    mug.rotation.set(k * .75, -.5, 0);
    const dim = 1 - dark * .75;
    lights.forEach((l, idx) => { l.intensity = (idx ? 2.5 : 3.6) * dim; });
    if (dt > 0) {
      steam.forEach(p => {
        const u = (T * .22 + p.ph) % 1;
        p.s.position.set(5.02 + Math.sin(T * 1.4 + p.ph * 12) * .045 * u, 6.52 + u * .42, 1.02 + Math.cos(T * 1.1 + p.ph * 9) * .03 * u);
        p.s.scale.setScalar(.12 + u * .2);
        p.s.material.opacity = Math.sin(u * Math.PI) * .24 * (1 - k);
      });
      blobs.forEach(q => {
        const y = .44 + Math.sin(T * q.sp + q.ph) * .145;
        q.b.position.set(q.rx * Math.cos(T * .3 + q.ph), y, Math.sin(T * .4 + q.ph) * .02);
        const s = 1 + Math.sin(T * .9 + q.ph) * .16;
        q.b.scale.set(s, 1 / Math.sqrt(s), s);
      });
      const lvl = rs?.status === "playing" ? (.35 + beat * .65) : (.18 + .15 * Math.sin(T * 1.7));
      vuBars.forEach(v => {
        const th = (v.k + .5) / 6;
        v.seg.visible = (lvl + (v.ch ? Math.sin(T * 7.3) * .08 : Math.cos(T * 5.9) * .08)) > th;
      });
      const shut = (T % 4.3) > 4.14;
      if (shut !== wasShut) { wasShut = shut; drawFace(shut); }
      fig.rotation.y = .16 + Math.sin(T * .85) * .08;
      const thump = rs?.status === "playing" ? 1 + beat * .018 : 1;
      speakers.forEach(sp => { sp.scale.set(thump, 1, thump); });
    }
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
