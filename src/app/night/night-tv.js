import * as THREE from "three";
import { canvas, tex, mesh, glow, bake, loadImage, rays, dice, picture, tagRough, PIXEL, DISPLAY } from "./night-kit.js";
import { VS, SCREEN_FS } from "./night-glsl.js";

export const SHELF = [.34, 3.42, 6.2];
export const SLOTS = [
  [-1.75, 1, 3.25], [1.95, 1, 3.05], [.05, 0, 3.3], [-2.5, 2, 2.75], [-5.5, 1, 2.8], [-3.45, 0, 2.7],
  [3.55, 0, 2.7], [5.6, 1, 2.85], [.75, 2, 2.7], [-5.75, 2, 2.5], [-6.75, 0, 2.8], [6.85, 0, 2.8],
];
const LOOKS = [
  ["smoke", 1, "КАДР"], ["wood1", 1, "ДУБЛЬ"], ["cream", 0, "СИНХРОН"], ["teal", 1, "ЭХО"], ["mustard", 1, "ТОН"], ["red", 0, "РЕПЛИКА"],
  ["black", 1, "МОНО-7"], ["wood0", 1, "ЛИРА"], ["violet", 0, "ТЕМБР"], ["cream", 1, "ПАУЗА"], ["wood2", 1, "ГОЛОС"], ["mustard", 0, "ФОНЕМА"],
];
const ALBEDO = { smoke: [.05, .045, .06], wood1: [.16, .07, .035], wood0: [.36, .2, .1], wood2: [.3, .15, .06], cream: [.62, .56, .46], teal: [.07, .16, .19], mustard: [.5, .24, .05], red: [.34, .03, .05], black: [.02, .018, .025], violet: [.11, .08, .27] };
const BODY = ["tv_side", "tv_wood", "tv_base", "tv_side", "tv_side", "tv_base", "tv_side", "tv_wood", "tv_wide", "tv_side", "tv_wood", "tv_wide"];
const SKIN = {
  smoke: { shell: ["#4a4458", .36] }, black: { shell: ["#1d1a24", .3], panel: ["#2c2735", .44] }, cream: { shell: ["#b5ad9c", .46] }, red: { shell: ["#97202f", .3] },
  teal: { shell: ["#2b5560", .36] }, mustard: { shell: ["#bd7d2c", .4] }, violet: { shell: ["#4a3a78", .36] },
  wood0: { wood: ["#e8c8a4", .34, 0, 2.2] }, wood1: { wood: ["#ffffff", .34, 0, 1.1] }, wood2: { wood: ["#e0a468", .34, 0, 2.6] },
};
export const DETENT = Math.PI / 6;
export const SWEEP = 4.7;
const DIAL = v => (.5 - v) * SWEEP;
const LED = { none: "#9c94b4", zero: "#ffb444", mid: "#ff3b3b", ok: "#39ff88" };

export function tintOf(img) {
  if (!img) return new THREE.Color().setHSL(262 / 360, .92, .64);
  const [, x] = canvas(24, 24);
  x.drawImage(img, 0, 0, 24, 24);
  const p = x.getImageData(0, 0, 24, 24).data, h = Array.from({ length: 18 }, () => [0, 0]);
  for (let i = 0; i < p.length; i += 4) {
    const r = p[i] / 255, g = p[i + 1] / 255, b = p[i + 2] / 255, mx = Math.max(r, g, b), s = mx - Math.min(r, g, b);
    if (s < .12) continue;
    const a = ((mx === r ? ((g - b) / s) % 6 : mx === g ? (b - r) / s + 2 : (r - g) / s + 4) * 60 + 360) % 360, k = h[Math.min(17, Math.floor(a / 20))];
    k[0] += s * mx;
    k[1] += a * s * mx;
  }
  const t = h.sort((a, b) => b[0] - a[0])[0];
  return new THREE.Color().setHSL((t[0] ? t[1] / t[0] : 262) / 360, .92, .64);
}

function cover(img, pos) {
  const ia = img.width / img.height, sa = 4 / 3;
  if (ia > sa) return new THREE.Vector4(sa / ia, 1, .5, .5);
  const k = ia / sa;
  return new THREE.Vector4(1, k, .5, 1 - k / 2 - pos * (1 - k));
}

function testCard(name) {
  const [c, x] = canvas(640, 480);
  ["#c8c8c8", "#c8c800", "#00c8c8", "#00c800", "#c800c8", "#c80000", "#0000c8"].forEach((f, i) => { x.fillStyle = f; x.fillRect(i * 92, 0, 93, 330); });
  ["#0000c8", "#111", "#c800c8", "#111", "#00c8c8", "#111", "#c8c8c8"].forEach((f, i) => { x.fillStyle = f; x.fillRect(i * 92, 330, 93, 44); });
  for (let i = 0; i < 64; i++) { x.fillStyle = `rgb(${i * 4},${i * 4},${i * 4})`; x.fillRect(i * 10, 374, 11, 106); }
  x.strokeStyle = "#fff";
  x.lineWidth = 5;
  x.beginPath();
  x.arc(320, 220, 186, 0, 7);
  x.stroke();
  x.fillStyle = "#08080c";
  x.fillRect(126, 170, 388, 104);
  x.fillStyle = "#fff";
  x.textAlign = "center";
  x.textBaseline = "middle";
  let s = 60;
  do x.font = `700 ${s}px ${PIXEL}`; while (x.measureText(name).width > 366 && (s -= 2) > 20);
  x.fillText(name, 320, 224);
  return c;
}

let aoCanvas = null, haloCanvas = null;
function aoMap(ctx) {
  if (ctx._aoMap) return ctx._aoMap;
  if (!aoCanvas) {
    const [c, x] = canvas(128, 128), g = x.createRadialGradient(64, 64, 18, 64, 64, 62);
    g.addColorStop(0, "rgba(0,0,0,.78)");
    g.addColorStop(.7, "rgba(0,0,0,.46)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    x.fillStyle = g;
    x.fillRect(0, 0, 128, 128);
    aoCanvas = c;
  }
  ctx._aoMap = tex(aoCanvas);
  return ctx._aoMap;
}
function haloMap(ctx) {
  if (ctx._haloMap) return ctx._haloMap;
  if (!haloCanvas) {
    const [c, x] = canvas(64, 64), g = x.createRadialGradient(32, 32, 1, 32, 32, 31);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(.35, "rgba(255,255,255,.45)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    x.fillStyle = g;
    x.fillRect(0, 0, 64, 64);
    haloCanvas = c;
  }
  ctx._haloMap = tex(haloCanvas);
  return ctx._haloMap;
}

function tvTrinkets(season, tile, W, H, zf, rr, one) {
  const tr = new THREE.Group();
  if (!season) return tr;
  const sx = (tile % 2 ? 1 : -1) * W * .34, ty = H / 2 + .004, tz = zf - .24;
  const own = m => { m.userData.own = true; return m; };
  const std = (col, r = .6, m = 0) => own(new THREE.MeshStandardMaterial({ color: col, roughness: r, metalness: m }));
  const gl = (col, k) => own(glow(col, k));
  if (season === "winter") {
    const snow = std("#eef4ff", .82);
    for (let k = 0; k < 3; k++) {
      const puff = mesh(new THREE.SphereGeometry(rr(.06, .11), 10, 8), snow, sx + (k - 1) * .12, ty + .018, tz + rr(-.03, .03));
      puff.scale.set(1.6, .34, 1.1);
      tr.add(puff);
    }
    if (tile % 2 === 0) {
      const col = one(["#e03038", "#f0b43c", "#3aa8ff"]);
      const orb = mesh(new THREE.SphereGeometry(.058, 14, 10), std(col, .18, .75), sx, ty + .056, tz + .02);
      const cap = mesh(new THREE.CylinderGeometry(.016, .018, .022, 10), std("#e8c060", .25, .85), sx, ty + .115, tz + .02);
      tr.add(orb, cap);
      const pine = std("#1e5432", .75);
      for (let k = 0; k < 4; k++) { const b = mesh(new THREE.ConeGeometry(.024, .11, 5), pine, sx + (k - 1.5) * .045, ty + .022, tz - .03); b.rotation.set(1.2, k * .7, .4); tr.add(b); }
    }
  } else if (season === "spring") {
    const pMat = std(one(["#ffb7cf", "#ff94b8", "#ffe4ec"]), .65), cMat = std("#f5c238", .5);
    for (let f = 0; f < 2; f++) {
      const fx = sx + (f ? .14 : -.04), fz = tz + (f ? -.04 : .03);
      for (let k = 0; k < 5; k++) {
        const a = k * Math.PI * 2 / 5, pet = mesh(new THREE.SphereGeometry(.032, 8, 6), pMat, fx + Math.cos(a) * .034, ty + .016, fz + Math.sin(a) * .034);
        pet.scale.set(1, .28, 1.25);
        pet.rotation.y = -a;
        tr.add(pet);
      }
      tr.add(mesh(new THREE.SphereGeometry(.018, 8, 6), cMat, fx, ty + .022, fz));
    }
  } else if (season === "summer") {
    const glass = own(new THREE.MeshPhysicalMaterial({ color: one(["#6cd8ff", "#ff8aa0", "#a6ffd8"]), transparent: true, opacity: .68, roughness: .12 }));
    const bell = mesh(new THREE.SphereGeometry(.055, 14, 10, 0, Math.PI * 2, 0, Math.PI * .68), glass, sx, ty + .06, tz + .04);
    const slip = mesh(new THREE.BoxGeometry(.028, .085, .003), std("#fff4e0", .7), sx, ty - .02, tz + .045);
    slip.rotation.z = rr(-.15, .15);
    tr.add(bell, slip);
  } else if (season === "autumn") {
    for (let k = 0; k < 3; k++) {
      const lf = mesh(new THREE.CylinderGeometry(.055, .048, .006, 5), std(one(["#d84824", "#e89828", "#b53624"]), .65), sx + (k - 1) * .11, ty + .006, tz + rr(-.04, .04));
      lf.rotation.y = rr(0, 6);
      tr.add(lf);
    }
    if (tile % 3 === 0) {
      tr.add(mesh(new THREE.CylinderGeometry(.042, .046, .09, 12), std("#e8dcc4", .55), sx - .04, ty + .045, tz));
      const fl = mesh(new THREE.SphereGeometry(.018, 8, 8), gl("#ffb840", 2.2), sx - .04, ty + .108, tz);
      fl.scale.set(.7, 1.5, .7);
      fl.layers.set(1);
      tr.add(fl);
    }
  } else if (season === "halloween") {
    const pk = mesh(new THREE.SphereGeometry(.068, 12, 10), std("#e86212", .52), sx, ty + .056, tz);
    pk.scale.set(1.18, .84, 1.12);
    const stem = mesh(new THREE.CylinderGeometry(.01, .016, .036, 6), std("#3d6828", .7), sx, ty + .115, tz);
    const eyeMat = gl("#ffd84a", 2.4);
    const eye1 = mesh(new THREE.SphereGeometry(.012, 6, 6), eyeMat, sx - .024, ty + .064, tz + .064);
    const eye2 = mesh(new THREE.SphereGeometry(.012, 6, 6), eyeMat, sx + .024, ty + .064, tz + .064);
    [eye1, eye2].forEach(e => e.layers.set(1));
    tr.add(pk, stem, eye1, eye2);
  }
  return tr;
}

export function drawOsd(x, v, note) {
  const t = v.t;
  x.clearRect(0, 0, 640, 480);
  const tag = (s, right, bg, fg) => {
    x.font = `700 62px ${PIXEL}`;
    x.textBaseline = "middle";
    x.textAlign = "left";
    const w = x.measureText(s).width + 30, px = right ? 590 - w : 50;
    x.fillStyle = bg;
    x.fillRect(px, 40, w, 62);
    x.strokeStyle = "rgba(255,255,255,.18)";
    x.lineWidth = 2;
    x.strokeRect(px + 1, 41, w - 2, 60);
    x.fillStyle = fg;
    x.fillText(s, px + 15, 74);
  };
  const ink = "rgba(6,5,12,.92)", pale = "#f4fff6";
  tag(`КАНАЛ ${v.i + 1}`, false, ink, pale);
  if (v.status === "ok") tag("В ЭФИРЕ", true, "#e0122c", "#fff");
  else if (t.total) tag(`${t.done} из ${t.total}`, true, ink, pale);
  if (t.total) {
    const n = Math.min(t.total, 26), w = 540 / n;
    x.fillStyle = ink;
    x.fillRect(42, 396, 556, 40);
    x.strokeStyle = "rgba(255,255,255,.14)";
    x.lineWidth = 2;
    x.strokeRect(43, 397, 554, 38);
    for (let k = 0; k < n; k++) { x.fillStyle = k < Math.round(t.done / t.total * n) ? "#d7ff3e" : "rgba(244,255,246,.3)"; x.fillRect(50 + k * w, 404, w - 5, 24); }
  }
  const banner = (s, bg) => {
    x.textAlign = "center";
    x.font = `700 92px ${PIXEL}`;
    const w = x.measureText(s).width + 60;
    x.fillStyle = bg;
    x.fillRect(320 - w / 2, 182, w, 104);
    x.fillStyle = "#fff";
    x.fillText(s, 320, 238);
  };
  if (note) banner(note[0], note[1]);
  else if (v.status === "zero") banner("НЕТ СИГНАЛА", "#1020d8");
  else if (v.status === "none") banner("ЖДЁТ КОМАНДУ", "#08080c");
}

export const statusOf = t => !t.total ? "none" : !t.done ? "zero" : t.done >= t.total ? "ok" : "mid";

export async function buildTV(ctx, t, i, tile) {
  const { mats, kit } = ctx, [x, row, W] = SLOTS[tile], H = W * .76, Z = W * .66, [look, side, brand] = LOOKS[tile];
  const g = new THREE.Group(), hull = new THREE.Group(), zf = Z / 2, { rr, one } = dice(tile * 97 + 13);
  const form = kit.meta(BODY[tile]), put = (geo, mat, px, py, pz) => { const m = mesh(geo, mat, px, py, pz); hull.add(m); return m; };
  const [img, ban] = await Promise.all([loadImage(...t.poster), loadImage(...t.banner)]);
  const tint = tintOf(img), name = t.name.split(/[:,]/)[0];
  const body = kit.make(BODY[tile], SKIN[look], 0, 0, 0, W);
  const sW = form.sW * W, sH = form.sH * W, sx = form.sx * W, sy = form.sy * W, sz = form.sz * W;

  const status = statusOf(t), card = status === "none" ? testCard(name) : null, a = card || ban || img || testCard(name), b = card || img || a;
  const wrap = im => { const k = im instanceof window.HTMLCanvasElement ? tex(im) : new THREE.Texture(im); k.colorSpace = THREE.SRGBColorSpace; k.needsUpdate = true; k.anisotropy = 4; return k; };
  const [oc, ox] = canvas(640, 480);
  const u = {
    tA: { value: wrap(a) }, tB: { value: wrap(b) }, tO: { value: tex(oc) }, rA: { value: cover(a, .3) }, rB: { value: cover(b, .22) }, uT: { value: 0 },
    uMix: { value: 1.2 }, uSig: { value: 1 }, uDim: { value: 1 }, uKick: { value: 0 }, uSeed: { value: tile * 1.7 + .3 }, uHover: { value: 0 }, uOn: { value: 0 }, uTint: { value: tint }, uPic: picture,
  };
  const bent = new THREE.PlaneGeometry(sW, sH, 28, 22), pa = bent.attributes.position;
  for (let k = 0; k < pa.count; k++) { const px = pa.getX(k) / sW * 2, py = pa.getY(k) / sH * 2; pa.setZ(k, W * .035 * (1 - (px * px + py * py) * .5)); }
  bent.computeVertexNormals();
  const scr = mesh(bent, new THREE.ShaderMaterial({ uniforms: { ...u, ...rays }, vertexShader: VS, fragmentShader: SCREEN_FS, toneMapped: false }), sx, sy, sz);
  scr.userData.rough = .06;

  const knobs = form.knobs.map(([kx, ky, r, big, kz], n) => {
    const h = new THREE.Group();
    h.add(kit.make(big ? "knob_a" : "knob_b", null, 0, 0, 0, W * r / (big ? .0275 : .027)));
    h.children[0].userData.part = { id: "tknob", i: n };
    h.position.set(kx * W, ky * W, kz * W);
    if (big) put(new THREE.PlaneGeometry(W * .1, W * .1), mats.dial, kx * W, ky * W, kz * W + .003);
    g.add(h);
    return h;
  });
  const keys = new THREE.InstancedMesh(kit.geometry("tbtn", { shell: ["#ffffff", .42] }), kit.props, form.buttons.length), down = form.buttons.map(() => 0), spot = new THREE.Object3D();
  const skin = form.buttons.map((b, k) => new THREE.Color(k === 4 ? "#b01c2c" : "#cfc6b4")), chosen = new THREE.Color("#b9d63a");
  let shown = -2;
  const sink = (dt, mode) => {
    if (mode !== shown) { shown = mode; skin.forEach((c, k) => keys.setColorAt(k, k === mode ? chosen : c)); keys.instanceColor.needsUpdate = true; }
    form.buttons.forEach(([kx, ky, kz, w, h, d], k) => {
      down[k] += ((k === mode ? .55 : 0) - down[k]) * (1 - Math.exp(-dt * 14));
      spot.position.set(kx * W, ky * W, (kz - d * down[k]) * W);
      spot.scale.set(w * W, h * W, d * W / .4);
      spot.updateMatrix();
      keys.setMatrixAt(k, spot.matrix);
    });
    keys.instanceMatrix.needsUpdate = true;
  };
  keys.userData.part = { id: "tkey" };
  keys.onBeforeRender = tagRough;
  sink(1, -1);
  const board = new THREE.Mesh(new THREE.PlaneGeometry(...(side ? [W * .115, W * .67] : [W * .92, W * .105])), new THREE.MeshBasicMaterial({ visible: false }));
  board.position.set(side ? W * .4185 : 0, side ? 0 : -W * .293, W * .34);
  board.layers.set(1);
  g.add(keys, board);
  const ledMat = glow(LED[status], 1.7);
  ledMat.userData.own = true;
  const led = mesh(new THREE.SphereGeometry(.0075 * W, 16, 12), ledMat, ...form.led.map(a => a * W));
  led.layers.set(1);
  const haloMat = new THREE.SpriteMaterial({ map: haloMap(ctx), color: LED[status], transparent: true, opacity: .45, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  haloMat.userData.own = true;
  const ledHalo = new THREE.Sprite(haloMat);
  ledHalo.position.set(...form.led.map(a => a * W));
  ledHalo.scale.setScalar(.055 * W);
  ledHalo.layers.set(1);
  const pilotLamps = (form.lamps || []).map((pos, k) => {
    const col = k === 0 ? "#ffb444" : k === 1 ? "#39ffb0" : LED[status];
    const pm = glow(col, k === 2 ? (status === "ok" ? 2.1 : .55) : 1.35);
    pm.userData.own = true;
    const m = mesh(k === 2 ? new THREE.BoxGeometry(.055 * W, .012 * W, .01 * W) : new THREE.SphereGeometry(.0058 * W, 12, 10), pm, ...pos.map(a => a * W));
    m.layers.set(1);
    g.add(m);
    return m;
  });
  const [bx, by, , bh, bz] = form.plate;
  put(new THREE.PlaneGeometry(bh * W * 3.7, bh * W * .92), mats.plate(brand, "#d8cdb8"), bx * W, by * W, bz * W + .002);
  if (row === 2) hull.add(kit.make("antenna", null, 0, H / 2 - .004, -.1));
  if (look === "violet" || look === "teal" || tile === 6) hull.add(kit.make("handle", null, 0, H / 2 - .002, .12, W));
  if (![2, 4, 5, 6, 8, 10, 11].includes(tile)) g.add(tvTrinkets(ctx.season, tile, W, H, zf, rr, one));
  const deco = mats.stickers;
  for (let k = 0; k < 1 + tile % 3; k++) {
    const s = put(new THREE.PlaneGeometry(.34, .34), one(deco), x < 0 ? W / 2 + .004 : -W / 2 - .004, rr(-H * .34, -H * .12), rr(-Z * .02, Z * .24));
    s.rotation.set(0, x < 0 ? Math.PI / 2 : -Math.PI / 2, 0);
    s.rotateZ(rr(-.4, .4));
  }
  if (side) { const s = put(new THREE.PlaneGeometry(W * .045, W * .045), one(deco), sx + sW * .42, -H * .452, zf - W * .0105); s.rotation.z = rr(-.3, .3); }

  let sign = null;
  if (row < 2) {
    const [c, y] = canvas(512, 150);
    y.fillStyle = "#1a0206";
    y.fillRect(0, 0, 512, 150);
    y.strokeStyle = "#ff4a5e";
    y.lineWidth = 8;
    y.strokeRect(10, 10, 492, 130);
    y.font = `76px ${DISPLAY}`;
    y.textAlign = "center";
    y.fillStyle = "#ff5c6e";
    y.fillText("В ЭФИРЕ", 256, 102);
    sign = new THREE.Group();
    sign.add(kit.make("sign", { shell: ["#8c8678", .42] }), mesh(new THREE.PlaneGeometry(1.395, .306), new THREE.MeshBasicMaterial({ map: tex(c), color: new THREE.Color(2.1, 1.7, 1.7), toneMapped: false }), 0, 0, .095));
    sign.position.set(.1, H / 2 + .16, zf - .45);
    g.add(sign);
  }
  bake(hull);
  const aoMat = new THREE.MeshBasicMaterial({ map: aoMap(ctx), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  aoMat.userData.own = true;
  const ao = new THREE.Mesh(new THREE.PlaneGeometry(W * 1.14, Z * 1.24), aoMat);
  ao.rotation.x = -Math.PI / 2;
  ao.position.set(0, -H / 2 - .024, .02);
  g.add(body, hull, scr, led, ledHalo, ao);
  const light = new THREE.PointLight(tint, 5, 6.5, 1.8);
  light.position.set(sx, sy, zf + 1);
  g.add(light);
  g.position.set(x, SHELF[row] + H / 2 + .03, .12 + rr(-.08, .1));
  g.rotation.y = -x * .012 + rr(-.07, .07);
  g.traverse(o => { if (o.isMesh) o.userData.pick = { kind: "tv", i }; });
  board.userData.pick = { kind: "panel" };
  const v = {
    t, i, tile, g, scr, u, light, tint, W, H, Z, zs: sz + W * .012, sW, sH, sx, sy, row, knobs, keys, board, sink, side, off: false,
    press: k => { if (k < down.length) down[k] = 1; },
    setLed(power, shownLed) {
      led.visible = shownLed;
      ledHalo.visible = shownLed;
      const litOn = power > .2;
      pilotLamps.forEach(m => { m.visible = litOn; });
    },
    sign, led, status, base: g.rotation.y, hover: 0, dim: 1, on: 0, art: img, two: a !== b, albedo: ALBEDO[look],
  };
  v.turn = 0;
  v.aim = () => { const { x, w } = picture.value, b = DIAL((x - .4) / 1.2); knobs[0].userData.r = side ? -(i + v.turn) * DETENT : b; knobs[1].userData.r = side ? b : DIAL(w); };
  v.aim();
  knobs.forEach(k => { k.rotation.z = k.userData.r; });
  v.paint = note => { drawOsd(ox, v, note); u.tO.value.needsUpdate = true; };
  v.sync = () => {
    const now = v.t;
    v.status = statusOf(now);
    u.uSig.value = v.status === "none" ? .93 : now.total ? now.done / now.total : 0;
    led.material.color.set(LED[v.status]).multiplyScalar(1.7);
    ledHalo.material.color.set(LED[v.status]);
    if (pilotLamps[2]) pilotLamps[2].material.color.set(v.status === "ok" ? "#ff3044" : LED[v.status]).multiplyScalar(v.status === "ok" ? 2.2 : .65);
    v.paint();
  };
  v.sync();
  return v;
}
