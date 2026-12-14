import * as THREE from "three";
import { canvas, tex, dice, shortName, DISPLAY, TEXT } from "./night-kit.js";

function label(t, e, tint, seed) {
  const [c, x] = canvas(748, 412);
  if (!e.ok) {
    x.setLineDash([20, 14]);
    x.lineWidth = 7;
    x.fillStyle = "rgba(5,3,8,.5)";
    x.fillRect(14, 14, 720, 384);
    x.strokeStyle = "rgba(255,255,255,.7)";
    x.strokeRect(14, 14, 720, 384);
    x.font = `150px ${DISPLAY}`;
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.fillStyle = "rgba(255,255,255,.62)";
    x.fillText(e.n, 374, 210);
    return tex(c);
  }
  const { rnd, rr } = dice(seed * 31 + 7);
  x.fillStyle = "#131018";
  x.fillRect(0, 0, 748, 412);
  x.fillStyle = "#1d1925";
  for (let i = 0; i < 26; i++) x.fillRect(0, i * 16, 748, 5);
  x.fillStyle = `#${tint.getHexString()}`;
  x.fillRect(44, 30, 660, 150);
  for (let i = 0; i < 24; i++) { x.fillStyle = `rgba(0,0,0,${rnd() * .09})`; x.fillRect(44 + rnd() * 600, 30 + rnd() * 140, rr(8, 90), rr(1, 6)); }
  x.fillStyle = "#0b0810";
  x.font = `104px ${DISPLAY}`;
  x.textBaseline = "middle";
  x.fillText(String(e.n), 58, 108);
  const lx = 78 + x.measureText(String(e.n)).width;
  x.font = `800 54px ${TEXT}`;
  let nm = shortName(t);
  while (x.measureText(nm).width > 690 - lx) nm = `${nm.replace(/…$/, "").slice(0, -1)}…`;
  x.fillText(nm, lx, 108);
  x.fillStyle = "#e9e4f2";
  x.fillRect(44, 180, 660, 12);
  x.fillStyle = "#05040a";
  x.beginPath();
  x.roundRect(120, 222, 508, 150, 24);
  x.fill();
  x.strokeStyle = "#3b3548";
  x.lineWidth = 5;
  x.stroke();
  x.fillStyle = "#2b1a12";
  x.beginPath();
  x.arc(232, 297, 62, 0, 7);
  x.arc(516, 297, 48, 0, 7);
  x.fill();
  return tex(c);
}

export function makeTapes(rack, v, aspect, eps) {
  const n = eps.length;
  if (!n) return [];
  const half = Math.tan(20 * Math.PI / 180) * 4, vw = half * 2 * aspect, step0 = vw * .93 / n, w = Math.min(.74, step0 * .93), step = Math.min(w * 1.1, step0);
  const list = eps.map((ep, k) => {
    const on = ep.ok, map = label(v.t, ep, v.tint, k + v.i), g = new THREE.Group(), reels = [];
    const front = new THREE.MeshStandardMaterial({ map, roughness: .42, emissive: "#ffffff", emissiveMap: map, emissiveIntensity: on ? .5 : .6 });
    const side = on ? new THREE.MeshStandardMaterial({ color: "#1a1622", roughness: .35 }) : new THREE.MeshBasicMaterial({ opacity: 0, depthWrite: false });
    g.add(new THREE.Mesh(new THREE.BoxGeometry(w, w * .55, on ? w * .14 : .001), [side, side, side, side, front, side]));
    if (on) for (const s of [-1, 1]) {
      const r = new THREE.Mesh(new THREE.RingGeometry(w * .03, w * .07, 6), new THREE.MeshBasicMaterial({ color: "#d9d4e6" }));
      r.position.set(s * w * .19, -w * .118, w * .0715);
      g.add(r);
      reels.push(r);
    }
    g.traverse(o => {
      o.layers.set(1);
      o.renderOrder = 20;
      if (!o.isMesh) return;
      o.userData.pick = { kind: "tape", i: k };
      [o.material].flat().forEach(m => { m.depthTest = false; m.transparent = true; });
    });
    g.position.set(-vw / 2 + vw * .035 + w / 2 + k * step, -half - 1.2, -4);
    rack.add(g);
    return { g, reels, y: -half + w * .42, lo: -half - 1.2, t0: window.performance.now() + 260 + k * 55, k, ep, up: 0 };
  });
  rack.updateWorldMatrix(true, true);
  return list;
}

export function dropTapes(rack, list) {
  list.forEach(a => {
    rack.remove(a.g);
    a.g.traverse(o => {
      if (!o.isMesh) return;
      o.geometry.dispose();
      [o.material].flat().forEach(m => { m.map?.dispose(); m.dispose(); });
    });
  });
}
