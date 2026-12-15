import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { canvas, tex, lit, mesh, bake, dice, tagRough, DISPLAY } from "./night-kit.js";
import { floor } from "./night-floor.js";
import { SHELF } from "./night-tv.js";
import { recorder, board, microphone, spines, clutter, garland } from "./night-props.js";
import { cat } from "./night-cat.js";
import { neonSign } from "./night-sign.js";
import { miyabi } from "./night-miyabi.js";
import { sofa } from "./night-sofa.js";
import { coin } from "./night-coin.js";
import { vacuum } from "./night-vac.js";
import { dressSeason } from "./night-season.js";
import { looks } from "./night-looks.js";

const BRICK = [.5, .18];

export function dayPart(hour = new Date().getHours()) {
  if (hour >= 5 && hour < 11) return { word: "УТРЕННИЙ", sign: "utro", sun: [.82, .5, .3], sky: [.27, .21, .25], dir: [.34, .3, 1], air: .5 };
  if (hour >= 11 && hour < 17) return { word: "ДНЕВНОЙ", sign: "den", sun: [.74, .68, .58], sky: [.27, .31, .4], dir: [-.2, .42, 1], air: .42 };
  if (hour >= 17 && hour < 22) return { word: "ВЕЧЕРНИЙ", sign: "vecher", sun: [1.15, .36, .12], sky: [.24, .11, .17], dir: [-.42, .2, 1], air: .7 };
  return { word: "НОЧНОЙ", sign: "noch", sun: [.1, .17, .34], sky: [.035, .055, .13], dir: [.3, .36, 1], air: 1 };
}

function wallTexture() {
  const W = 2048, H = 1024, [c, x] = canvas(W, H), { rnd, rr } = dice(4242), ux = W / 30, uy = H / 15;
  x.fillStyle = "#1b1523";
  x.fillRect(0, 0, W, H);
  x.save();
  x.translate(1024, 520);
  x.rotate(-.09);
  x.fillStyle = "#5a21d8";
  x.fillRect(-1400, -190, 2800, 210);
  x.fillStyle = "#ff5a1f";
  x.fillRect(-1400, 40, 2800, 46);
  x.font = `330px ${DISPLAY}`;
  x.textAlign = "center";
  x.fillStyle = "#0f0a17";
  x.fillText("ОЗВУЧКА", -20, 18);
  x.restore();
  x.fillStyle = "rgba(215,255,62,.5)";
  for (let i = 0; i < 46; i++) for (let j = 0; j < 22; j++) {
    x.beginPath();
    x.arc(2030 - i * 22, 1000 - j * 22, Math.max(0, 9 - i * .2 - j * .16), 0, 7);
    x.fill();
  }
  for (const [px, py, s] of [[420, 330, "#d7ff3e"], [1290, 260, "#ff5a1f"], [1680, 700, "#8a5cff"]]) for (let k = 0; k < 7; k++) {
    x.fillStyle = s;
    x.globalAlpha = .7;
    x.fillRect(px + k * 13, py, 3 + rnd() * 3, 40 + rnd() * 150);
    x.globalAlpha = 1;
  }
  const bw = BRICK[0] * ux, bh = BRICK[1] * uy;
  for (let r = 0; r * bh < H; r++) for (let i = -1; i * bw < W; i++) {
    const px = (i + (r % 2) / 2) * bw, py = H - (r + 1) * bh;
    x.fillStyle = rnd() > .5 ? `rgba(255,224,200,${rr(0, .09)})` : `rgba(8,4,14,${rr(.04, .34)})`;
    x.fillRect(px + 2, py + 2, bw - 3, bh - 3);
    if (rnd() > .975) { x.fillStyle = "rgba(38,24,28,.82)"; x.fillRect(px + 2, py + 2, bw * rr(.45, .95), bh - 3); }
    x.fillStyle = "rgba(255,230,210,.08)";
    x.fillRect(px + 2, py + 2, bw - 4, 2);
    x.fillStyle = "rgba(0,0,0,.64)";
    x.fillRect(px, py, bw, 2.2);
    x.fillRect(px, py, 2.2, bh);
  }
  for (let i = 0; i < 60; i++) {
    const px = rnd() * W, g = x.createLinearGradient(0, 0, 0, rr(200, 700));
    g.addColorStop(0, `rgba(0,0,0,${rr(.1, .34)})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    x.fillStyle = g;
    x.fillRect(px, 0, rr(6, 46), H);
  }
  const t = tex(c);
  t.anisotropy = 16;
  return t;
}

function brickBump() {
  const [c, x] = canvas(1024, 512), { rnd, rr } = dice(8);
  x.fillStyle = "#141414";
  x.fillRect(0, 0, 1024, 512);
  for (let r = 0; r < 8; r++) for (let i = -1; i < 8; i++) {
    const px = (i + (r % 2) / 2) * 128, py = 512 - (r + 1) * 64, v = Math.round(rr(145, 232));
    x.fillStyle = `rgb(${v},${v},${v})`;
    x.beginPath();
    x.roundRect(px + 5, py + 5, 118, 54, 7);
    x.fill();
    x.strokeStyle = `rgb(${Math.max(40, v - 55)},${Math.max(40, v - 55)},${Math.max(40, v - 55)})`;
    x.lineWidth = 3;
    x.stroke();
    for (let k = 0; k < 10; k++) { x.fillStyle = `rgba(0,0,0,${rr(.05, .18)})`; x.fillRect(px + rr(8, 110), py + rr(8, 50), rr(4, 22), rr(2, 5)); }
  }
  for (let i = 0; i < 7500; i++) { x.fillStyle = `rgba(${rnd() > .5 ? "255,255,255" : "0,0,0"},${rr(.04, .22)})`; x.fillRect(rnd() * 1024, rnd() * 512, rr(1, 6), rr(1, 4)); }
  const b = tex(c, { data: true, repeat: [30 / (BRICK[0] * 8), 15 / (BRICK[1] * 8)] });
  b.anisotropy = 16;
  return b;
}

function rack(ctx, scene) {
  const { mats, kit } = ctx, g = new THREE.Group(), prims = [], steel = { shell: ["#3c364a", .4, .4] };
  const add = (geo, m, x, y, z) => { const k = mesh(geo, m, x, y, z); g.add(k); return k; };
  SHELF.forEach(y => {
    add(new RoundedBoxGeometry(17.4, .16, 2.6, 2, .03), mats.dark, 0, y - .08, 0);
    add(new RoundedBoxGeometry(17.42, .065, .055, 2, .015), mats.chrome, 0, y - .012, 1.29);
    for (let i = -8; i <= 8; i++) add(new THREE.CylinderGeometry(.018, .018, .02, 10), mats.chrome, i * 1.05, y - .09, 1.31).rotation.x = Math.PI / 2;
    if (y > 1) add(new THREE.BoxGeometry(16.6, .016, .03), mats.strip, 0, y - .168, 1.12);
    prims.push({ x: 0, y: y - .08, z: 0, hx: 8.7, hy: .08, hz: 1.3, color: [.06, .055, .075] });
  });
  for (const [x, z] of [[-8.6, -1.2], [-8.6, 1.2], [8.6, -1.2], [8.6, 1.2], [-2.95, -1.2], [2.95, -1.2]]) {
    g.add(kit.make("post", steel, x, 0, z));
    if (z > 0) SHELF.forEach(y => { const b = kit.make("bracket", steel, x - Math.sign(x) * .055, y - .12, z); b.rotation.y = -Math.sign(x) * Math.PI / 2; g.add(b); });
    if (z > 0) prims.push({ x, y: 4.8, z, hx: .055, hy: 4.8, hz: .055, color: [.06, .055, .075] });
  }
  for (const s of [-1, 1]) {
    const k = add(new THREE.BoxGeometry(6.4, .05, .02), mats.dark, s * 5.8, 4.7, -1.24);
    k.rotation.z = s * .52;
  }
  for (const [y, z, r, m] of [[9.35, -1.7, .12, mats.steel], [9.62, -1.5, .07, mats.red], [9.1, -1.95, .05, mats.dark]]) add(new THREE.CylinderGeometry(r, r, 30, 18), m, 0, y, z).rotation.z = Math.PI / 2;
  for (let i = -5; i <= 5; i++) add(new THREE.TorusGeometry(.135, .022, 8, 22), mats.dark, i * 2.6, 9.35, -1.7).rotation.y = Math.PI / 2;
  bake(g);
  scene.add(g);
  return prims;
}

function foam(ctx, scene) {
  const geo = new THREE.BufferGeometry();
  const pos = [], nrm = [], idx = [];
  const ribs = 4, s = .33, d = .11;
  for (let r = 0; r < ribs; r++) {
    const x0 = -s / 2 + r * s / ribs, xm = x0 + s / ribs / 2, x1 = x0 + s / ribs, y0 = -s / 2, y1 = s / 2;
    const base = pos.length / 3;
    pos.push(x0, y0, 0, xm, y0, d, xm, y1, d, x0, y1, 0, xm, y0, d, x1, y0, 0, x1, y1, 0, xm, y1, d);
    const l = Math.hypot(d, s / ribs / 2), nx = d / l, nz = (s / ribs / 2) / l;
    nrm.push(-nx, 0, nz, -nx, 0, nz, -nx, 0, nz, -nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz, nx, 0, nz);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3, base + 4, base + 5, base + 6, base + 4, base + 6, base + 7);
  }
  geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute("normal", new THREE.Float32BufferAttribute(nrm, 3));
  geo.setIndex(idx);
  const spots = [], blocks = [[9.05, .6, 9, 9], [-11.85, 5.9, 8, 10], [-11.85, .4, 8, 6], [9.05, 7.6, 9, 6]];
  const backMat = lit({ color: "#120e19", roughness: .88 });
  for (const [x0, y0, nx, ny] of blocks) {
    const bw = nx * .355 + .14, bh = ny * .355 + .14;
    scene.add(mesh(new THREE.BoxGeometry(bw, bh, .04), backMat, x0 + (nx - 1) * .355 / 2, y0 + (ny - 1) * .355 / 2, -2.26));
    for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) spots.push([x0 + i * .355, y0 + j * .355, (i + j) % 2, (Math.floor(i / 3) + Math.floor(j / 3)) % 3]);
  }
  const m = new THREE.InstancedMesh(geo, lit({ color: "#ffffff", roughness: .9 }), spots.length), o = new THREE.Object3D();
  spots.forEach(([x, y, rot, k], i) => {
    o.position.set(x, y, -2.24);
    o.rotation.set(0, 0, rot ? Math.PI / 2 : 0);
    o.updateMatrix();
    m.setMatrixAt(i, o.matrix);
    m.setColorAt(i, new THREE.Color(["#262133", "#322a47", "#1e1a29"][k]));
  });
  m.userData.rough = .9;
  m.onBeforeRender = tagRough;
  scene.add(m);
}

function posters(ctx, scene, tvs) {
  const top = tvs.slice().sort((a, b) => a.i - b.i).filter(v => v.art).slice(0, 2);
  top.forEach((v, n) => {
    const [c, x] = canvas(420, 620), img = v.art, k = Math.max(420 / img.width, 520 / img.height);
    x.fillStyle = "#e9e2d2";
    x.fillRect(0, 0, 420, 620);
    x.save();
    x.beginPath();
    x.rect(18, 18, 384, 496);
    x.clip();
    x.drawImage(img, 210 - img.width * k / 2, 18, img.width * k, img.height * k);
    x.restore();
    x.fillStyle = "#17121f";
    x.textAlign = "center";
    x.font = `46px ${DISPLAY}`;
    x.fillText(n ? "2-Е МЕСТО" : "ЛИДЕР", 210, 582);
    const p = new THREE.Group();
    p.add(mesh(new THREE.PlaneGeometry(1.5, 2.21), lit({ map: tex(c), roughness: .8 })));
    for (const [a, b] of [[-1, 1], [1, 1], [-1, -1], [1, -1]]) { const t = mesh(new THREE.PlaneGeometry(.34, .12), lit({ color: "#cfc68f", transparent: true, opacity: .75, roughness: .5 }), a * .7, b * 1.06, .006); t.rotation.z = -a * b * .75; p.add(t); }
    p.position.set(n ? -11.55 : 11.55, n ? 4.65 : 5.45, -2.06);
    p.rotation.z = n ? .04 : -.035;
    scene.add(p);
  });
}

function weather(ctx, scene) {
  const { rr } = dice(55), look = { winter: ["#e9f2ff", .03, 420, .05], spring: ["#ffe3ee", .026, 260, .03], summer: ["#ffe9b8", .024, 300, .02], autumn: ["#ffd9ae", .028, 420, .02], halloween: ["#b79cff", .03, 420, .03] }[ctx.season] || ["#cdbcff", .028, 420, .02];
  const n = look[2], p = new Float32Array(n * 3), sp = new Float32Array(n);
  for (let i = 0; i < n; i++) { p.set([rr(-11, 11), rr(0, 10), rr(1, 11)], i * 3); sp[i] = rr(.5, 1.5); }
  const geo = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(p, 3));
  const [c, x] = canvas(32, 32), soft = x.createRadialGradient(16, 16, 1, 16, 16, 15);
  [[0, 1], [.45, .75], [1, 0]].forEach(([at, v]) => soft.addColorStop(at, `rgba(255,255,255,${v})`));
  x.fillStyle = soft;
  x.fillRect(0, 0, 32, 32);
  const dust = new THREE.Points(geo, new THREE.PointsMaterial({ map: tex(c), color: look[0], size: look[1], transparent: true, opacity: .5, blending: THREE.AdditiveBlending, depthWrite: false }));
  dust.layers.set(1);
  scene.add(dust);
  return { tick(T, dt) {
    dust.rotation.y = Math.sin(T * .05) * .08;
    for (let i = 0; i < n; i++) { p[i * 3 + 1] -= dt * look[3] * sp[i]; p[i * 3] += Math.sin(T + i) * dt * look[3] * .4; if (p[i * 3 + 1] < 0) p[i * 3 + 1] = 10; }
    geo.attributes.position.needsUpdate = true;
  } };
}

export function buildRoom(ctx, scene, tvs) {
  const look = looks(ctx.season), part = dayPart(), wallMap = wallTexture();
  part.sun = part.sun.map((k, i) => k * look.sun[i]);
  part.sky = part.sky.map((k, i) => k * look.sky[i]);
  part.air *= look.haze;
  scene.add(mesh(new THREE.PlaneGeometry(30, 15), lit({ map: wallMap, bumpMap: brickBump(), bumpScale: 6.5, roughness: .84 }), 0, 5.6, -2.3));
  const mirror = floor(ctx, scene), shelves = rack(ctx, scene);
  foam(ctx, scene);
  const books = spines(ctx, scene, [[2.4, 3.55, SHELF[2]], [-8.3, -7.15, SHELF[2]], [-8.35, -7.05, SHELF[1]], [3.6, 4.05, SHELF[1]]]);
  const room = { part, spots: look.spots, wallMap, mirror, books, season: null };
  room.dress = list => {
    if (room.stuff) {
      room.stuff.dispose?.();
      scene.remove(room.stuff.g);
      room.stuff.g.traverse(o => { o.geometry?.dispose(); });
    }
    const stuff = clutter(ctx, list), wires = new THREE.Group();
    for (let i = 0; i < Math.min(10, list.length - 1); i++) {
      const p = list[i].g.position, q = list[(i + 3) % list.length].g.position;
      const c = new THREE.CatmullRomCurve3([new THREE.Vector3(p.x, p.y - .5, -1.1), new THREE.Vector3((p.x + q.x) / 2 + (i % 3 - 1) * .5, Math.min(p.y, q.y) - .9 - (i % 4) * .25, -1.55), new THREE.Vector3(q.x, q.y - .4, -1.1)]);
      wires.add(mesh(new THREE.TubeGeometry(c, 34, i % 2 ? .024 : .032, 8), i % 4 === 0 ? ctx.mats.red : i % 4 === 2 ? ctx.mats.steel : ctx.mats.rubber));
      const mid = c.getPoint(.5);
      wires.add(mesh(new THREE.CylinderGeometry(.04, .04, .05, 8), ctx.mats.chrome, mid.x, mid.y, mid.z));
    }
    const patch = mesh(new THREE.BoxGeometry(.42, .62, .12), ctx.mats.dark, -9.2, 3.2, -2.18);
    wires.add(patch);
    for (let k = 0; k < 4; k++) {
      const cx = -9.2 + (k - 1.5) * .08;
      const c = new THREE.CatmullRomCurve3([new THREE.Vector3(cx, 2.9, -2.14), new THREE.Vector3(cx - .18, 2.0, -2.06), new THREE.Vector3(cx + .3, .6, -1.85)]);
      wires.add(mesh(new THREE.TubeGeometry(c, 18, .018, 6), k % 2 ? ctx.mats.rubber : ctx.mats.red));
    }
    stuff.g.add(bake(wires));
    scene.add(stuff.g);
    room.stuff = stuff;
    room.fixed = [...shelves, ...books.prims, ...stuff.prims];
    room.season?.settle(list);
  };
  room.dress(tvs);
  room.season = dressSeason(ctx, scene, tvs);
  const kitty = cat(ctx, scene), couch = sofa(ctx, scene, mirror.carpet), vac = vacuum(ctx, scene, mirror);
  return Object.assign(room, { neon: neonSign(ctx, scene, part.word, part.sign), cat: kitty, miyabi: miyabi(ctx, scene), coin: coin(ctx, scene), vac, couch, deck: recorder(ctx, scene), led: board(ctx, scene), mic: microphone(ctx, scene), garland: garland(ctx, scene), weather: weather(ctx, scene), posters: () => posters(ctx, scene, tvs) });
}
