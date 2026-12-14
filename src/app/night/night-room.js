import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { canvas, tex, lit, mesh, bake, dice, tagRough, DISPLAY } from "./night-kit.js";
import { floor } from "./night-floor.js";
import { SHELF } from "./night-tv.js";
import { recorder, board, microphone, spines, clutter, garland } from "./night-props.js";
import { cat } from "./night-cat.js";
import { neonSign } from "./night-sign.js";
import { neko } from "./night-neko.js";
import { miyabi } from "./night-miyabi.js";
import { sofa } from "./night-sofa.js";
import { vacuum } from "./night-vac.js";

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
    x.fillStyle = rnd() > .5 ? `rgba(255,236,255,${rr(0, .07)})` : `rgba(0,0,0,${rr(0, .3)})`;
    x.fillRect(px, py, bw, bh);
    if (rnd() > .985) { x.fillStyle = "rgba(26,20,30,.85)"; x.fillRect(px, py, bw * rr(.4, 1), bh); }
    x.fillStyle = "rgba(0,0,0,.5)";
    x.fillRect(px, py, bw, 1.6);
    x.fillRect(px, py, 1.6, bh);
  }
  for (let i = 0; i < 60; i++) {
    const px = rnd() * W, g = x.createLinearGradient(0, 0, 0, rr(200, 700));
    g.addColorStop(0, `rgba(0,0,0,${rr(.1, .34)})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    x.fillStyle = g;
    x.fillRect(px, 0, rr(6, 46), H);
  }
  return tex(c);
}

function brickBump() {
  const [c, x] = canvas(512, 256), { rnd, rr } = dice(8);
  x.fillStyle = "#1c1c1c";
  x.fillRect(0, 0, 512, 256);
  for (let r = 0; r < 8; r++) for (let i = -1; i < 8; i++) {
    const px = (i + (r % 2) / 2) * 64, v = Math.round(rr(150, 225));
    x.fillStyle = `rgb(${v},${v},${v})`;
    x.beginPath();
    x.roundRect(px + 3, 256 - (r + 1) * 32 + 3, 58, 26, 4);
    x.fill();
  }
  for (let i = 0; i < 2600; i++) { x.fillStyle = `rgba(${rnd() > .5 ? "255,255,255" : "0,0,0"},${rr(.04, .2)})`; x.fillRect(rnd() * 512, rnd() * 256, rr(1, 5), rr(1, 4)); }
  return tex(c, { data: true, repeat: [30 / (BRICK[0] * 8), 15 / (BRICK[1] * 8)] });
}

function rack(ctx, scene) {
  const { mats, kit } = ctx, g = new THREE.Group(), prims = [], steel = { shell: ["#3c364a", .4, .4] };
  const add = (geo, m, x, y, z) => { const k = mesh(geo, m, x, y, z); g.add(k); return k; };
  SHELF.forEach(y => {
    add(new RoundedBoxGeometry(17.4, .12, 2.6, 2, .03), mats.dark, 0, y - .06, 0);
    add(new RoundedBoxGeometry(17.42, .05, .05, 2, .015), mats.chrome, 0, y - .005, 1.29);
    for (let i = -8; i <= 8; i++) add(new THREE.CylinderGeometry(.018, .018, .02, 10), mats.chrome, i * 1.05, y - .07, 1.31).rotation.x = Math.PI / 2;
    if (y > 1) add(new THREE.BoxGeometry(16.6, .016, .03), mats.strip, 0, y - .128, 1.12);
    prims.push({ x: 0, y: y - .06, z: 0, hx: 8.7, hy: .06, hz: 1.3, color: [.06, .055, .075] });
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
  const geo = new THREE.ConeGeometry(.25, .2, 4, 1, true);
  geo.rotateY(Math.PI / 4);
  geo.rotateX(Math.PI / 2);
  const spots = [];
  for (const [x0, y0, nx, ny] of [[9.05, .6, 9, 9], [-11.85, 5.9, 8, 10], [-11.85, .4, 8, 6], [9.05, 7.6, 9, 6]]) for (let i = 0; i < nx; i++) for (let j = 0; j < ny; j++) spots.push([x0 + i * .355, y0 + j * .355, (Math.floor(i / 3) + Math.floor(j / 3)) % 3]);
  const m = new THREE.InstancedMesh(geo, lit({ color: "#ffffff", roughness: .95 }), spots.length), o = new THREE.Object3D();
  spots.forEach(([x, y, k], i) => {
    o.position.set(x, y, -2.2);
    o.updateMatrix();
    m.setMatrixAt(i, o.matrix);
    m.setColorAt(i, new THREE.Color(["#2c2438", "#3b2a6b", "#241d2e"][k]));
  });
  m.userData.rough = .95;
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
    p.position.set(n ? -10.98 : 10.98, n ? 4.35 : 5.6, -2.06);
    p.rotation.z = n ? .04 : -.035;
    scene.add(p);
  });
}

function weather(ctx, scene) {
  const { rr } = dice(55), look = { winter: ["#e9f2ff", .03, 420, .05], spring: ["#ffb7d5", .075, 90, .34], autumn: ["#cdbcff", .028, 420, .02], summer: ["#e8ff8a", .05, 70, 0] }[ctx.season] || ["#cdbcff", .028, 420, .02];
  const n = look[2], p = new Float32Array(n * 3), sp = new Float32Array(n);
  for (let i = 0; i < n; i++) { p.set([rr(-11, 11), rr(0, 10), rr(1, 11)], i * 3); sp[i] = rr(.5, 1.5); }
  const geo = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(p, 3));
  const [c, x] = canvas(32, 32), soft = x.createRadialGradient(16, 16, 1, 16, 16, 15);
  [[0, 1], [.45, .75], [1, 0]].forEach(([at, v]) => soft.addColorStop(at, `rgba(255,255,255,${v})`));
  x.fillStyle = soft;
  x.fillRect(0, 0, 32, 32);
  const dust = new THREE.Points(geo, new THREE.PointsMaterial({ map: tex(c), color: look[0], size: look[1], transparent: true, opacity: ctx.season === "spring" ? .8 : .5, blending: ctx.season === "spring" ? THREE.NormalBlending : THREE.AdditiveBlending, depthWrite: false }));
  dust.layers.set(1);
  scene.add(dust);
  if (ctx.season === "autumn" || ctx.season === "spring") {
    const N = 70, s = new THREE.Shape(), o = new THREE.Object3D();
    if (ctx.season === "autumn") for (let i = 0; i < 10; i++) { const r = i % 2 ? .05 : .13, a = i * Math.PI / 5; s[i ? "lineTo" : "moveTo"](Math.cos(a) * r, Math.sin(a) * r); }
    else s.ellipse(0, 0, .07, .045, 0, 7);
    const m = new THREE.InstancedMesh(new THREE.ShapeGeometry(s), lit({ roughness: .8, side: THREE.DoubleSide }), N), pal = ctx.season === "autumn" ? ["#d9641e", "#c98a1c", "#a8321c"] : ["#ffb7d5", "#ff9cc4", "#ffd9e8"];
    for (let i = 0; i < N; i++) { o.position.set(rr(-8, 8), .02 + i * .0002, rr(1.6, 7)); o.rotation.set(-Math.PI / 2 + rr(-.15, .15), 0, rr(0, 6)); o.updateMatrix(); m.setMatrixAt(i, o.matrix); m.setColorAt(i, new THREE.Color(pal[i % 3])); }
    m.userData.rough = .8;
    m.onBeforeRender = tagRough;
    scene.add(m);
  }
  return { tick(T, dt) {
    dust.rotation.y = Math.sin(T * .05) * .08;
    if (!look[3]) { dust.position.y = Math.sin(T * .3) * .3; return; }
    for (let i = 0; i < n; i++) { p[i * 3 + 1] -= dt * look[3] * sp[i]; p[i * 3] += Math.sin(T + i) * dt * look[3] * .4; if (p[i * 3 + 1] < 0) p[i * 3 + 1] = 10; }
    geo.attributes.position.needsUpdate = true;
  } };
}

export function buildRoom(ctx, scene, tvs) {
  const part = dayPart(), wallMap = wallTexture();
  scene.add(mesh(new THREE.PlaneGeometry(30, 15), lit({ map: wallMap, bumpMap: brickBump(), bumpScale: 5, roughness: .86 }), 0, 5.6, -2.3));
  const mirror = floor(ctx, scene), shelves = rack(ctx, scene);
  foam(ctx, scene);
  const books = spines(ctx, scene, [[2.4, 3.55, SHELF[2]], [-8.3, -7.15, SHELF[2]], [-8.35, -7.05, SHELF[1]], [3.6, 4.05, SHELF[1]]]);
  const room = { part, wallMap, mirror, books };
  room.dress = list => {
    if (room.stuff) {
      scene.remove(room.stuff.g);
      room.stuff.g.traverse(o => { o.geometry?.dispose(); });
    }
    const stuff = clutter(ctx, list), wires = new THREE.Group();
    for (let i = 0; i < Math.min(9, list.length - 1); i++) {
      const p = list[i].g.position, q = list[(i + 3) % list.length].g.position;
      const c = new THREE.CatmullRomCurve3([new THREE.Vector3(p.x, p.y - .5, -1.1), new THREE.Vector3((p.x + q.x) / 2 + (i % 3 - 1) * .5, Math.min(p.y, q.y) - .9 - (i % 4) * .25, -1.5), new THREE.Vector3(q.x, q.y - .4, -1.1)]);
      wires.add(mesh(new THREE.TubeGeometry(c, 34, .028, 6), i % 3 ? ctx.mats.rubber : ctx.mats.red));
    }
    stuff.g.add(bake(wires));
    scene.add(stuff.g);
    room.stuff = stuff;
    room.fixed = [...shelves, ...books.prims, ...stuff.prims];
  };
  room.dress(tvs);
  const kitty = cat(ctx, scene), couch = sofa(ctx, scene, mirror.carpet), vac = vacuum(ctx, scene);
  return Object.assign(room, { neon: neonSign(ctx, scene, part.word, part.sign), cat: kitty, neko: neko(ctx, scene, kitty, vac), miyabi: miyabi(ctx, scene), vac, couch, deck: recorder(ctx, scene), led: board(ctx, scene), mic: microphone(ctx, scene), garland: garland(ctx, scene), weather: weather(ctx, scene), posters: () => posters(ctx, scene, tvs) });
}
