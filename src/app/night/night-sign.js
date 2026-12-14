import * as THREE from "three";
import { canvas, tex, mesh, DISPLAY } from "./night-kit.js";

const STORE = "project_night_sign";
const W = 1024;
const H = 420;
const UNIT = 4.4 / W;
const LINES = [[180, 170], [375, 190]];
export const NEON_COLORS = ["#ff4a1c", "#ffb444", "#d7ff3e", "#39ff88", "#39d7ff", "#8a5cff", "#ff5ad0", "#f6f2ff"];
const FIRST = { a: "#ff4a1c", b: "#d7ff3e", blink: false };

const TUBE_VS = "varying vec3 vN,vV;void main(){vec4 p=modelViewMatrix*vec4(position,1.);vN=normalize(normalMatrix*normal);vV=normalize(-p.xyz);gl_Position=projectionMatrix*p;}";
const TUBE_FS = `
uniform vec3 uC; uniform float uK; varying vec3 vN,vV;
void main(){
  vec3 n=normalize(vN); float f=clamp(abs(dot(n,normalize(vV))),0.,1.), e=pow(1.-f,3.);
  vec3 glass=vec3(.05,.045,.06)+vec3(.35)*e+vec3(.55)*smoothstep(.93,.99,dot(n,normalize(vec3(-.35,.75,.55))));
  vec3 hot=mix(uC,vec3(1.),.62)*1.12, lit=mix(uC*.95+.02,hot,pow(f,3.2));
  gl_FragColor=vec4(mix(glass,lit,uK),1.);
}`;

const stored = () => { try { return { ...FIRST, ...JSON.parse(window.localStorage.getItem(STORE) || "{}") }; } catch (_) { return { ...FIRST }; } };

export function neonSign(ctx, scene, word, name) {
  const look = stored(), g = new THREE.Group(), [crisp, cx] = canvas(W, H), [soft, sx] = canvas(W / 2, H / 2), map = tex(crisp), halo = tex(soft), words = [word, "ЭФИР"];
  const tubes = [`neon_${name}`, "neon_efir"].map((part, i) => {
    const [base, size] = LINES[i], box = ctx.kit.meta(part).box;
    let px = size;
    cx.textAlign = "center";
    do cx.font = `${px}px ${DISPLAY}`; while (cx.measureText(words[i]).width > 950 && (px -= 4));
    const m = cx.measureText(words[i]), k = (m.actualBoundingBoxLeft + m.actualBoundingBoxRight) * UNIT / (box[1] - box[0]), low = (H / 2 - base - m.actualBoundingBoxDescent) * UNIT;
    const place = o => { o.scale.setScalar(k); o.position.set((m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2 * UNIT - (box[0] + box[1]) / 2 * k, low - box[2] * k, 0); return o; };
    const t = new THREE.Mesh(ctx.kit.geometry(part), new THREE.ShaderMaterial({ uniforms: { uC: { value: new THREE.Color() }, uK: { value: 1 } }, vertexShader: TUBE_VS, fragmentShader: TUBE_FS, toneMapped: false }));
    t.layers.set(1);
    g.add(place(t), place(ctx.kit.make(`rail_${i ? "efir" : name}`, { black: ["#2a2632", .4, .4], rubber: ["#15121a", .6] })));
    return { t, px, line: i, k: 1, font: cx.font };
  });
  for (const x of [-1.5, 1.5]) g.add(mesh(new THREE.CylinderGeometry(.014, .014, 3.4, 8), ctx.mats.chrome, x, 2.3, -.1));
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(4.4, 1.8), new THREE.MeshBasicMaterial({ map: halo, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
  glow.position.z = .05;
  glow.layers.set(1);
  g.add(glow);
  const hits = [.42, -.42].map((y, i) => {
    const h = new THREE.Mesh(new THREE.PlaneGeometry(4.3, .82), new THREE.MeshBasicMaterial({ visible: false }));
    h.position.set(0, y, .06);
    h.layers.set(1);
    h.userData.pick = { kind: "neon" };
    h.userData.part = { id: "line", i };
    g.add(h);
    return h;
  });
  g.position.set(4.95, 7.56, .3);
  g.scale.setScalar(.9);
  g.rotation.y = -.16;
  const l = new THREE.PointLight("#ff6a2c", 26, 9, 1.7);
  l.position.set(4.95, 7.5, 1.8);
  scene.add(g, l);
  const rgb = [[0, 0, 0], [0, 0, 0]], c = new THREE.Color();
  let power = 1;

  function paint() {
    cx.clearRect(0, 0, W, H);
    sx.clearRect(0, 0, W / 2, H / 2);
    tubes.forEach((q, i) => {
      const col = i ? look.b : look.a, y = LINES[i][0];
      q.t.material.uniforms.uC.value.set(col);
      c.set(col);
      rgb[i] = [c.r, c.g, c.b].map(v => v * 4.6 + .2);
      cx.font = q.font;
      cx.textAlign = "center";
      cx.lineJoin = "round";
      cx.shadowColor = cx.strokeStyle = col;
      cx.shadowBlur = 26;
      cx.lineWidth = 9;
      cx.strokeText(words[i], W / 2, y);
      cx.shadowBlur = 0;
      cx.strokeStyle = "#fff";
      cx.lineWidth = 3;
      cx.strokeText(words[i], W / 2, y);
      sx.save();
      sx.scale(.5, .5);
      sx.font = q.font;
      sx.textAlign = "center";
      sx.lineJoin = "round";
      sx.filter = "blur(9px)";
      sx.strokeStyle = col;
      sx.lineWidth = 13;
      sx.strokeText(words[i], W / 2, y);
      sx.restore();
    });
    sx.globalCompositeOperation = "destination-in";
    for (const [x1, y1] of [[W / 2, 0], [0, H / 2]]) {
      const f = sx.createLinearGradient(0, 0, x1, y1);
      [[0, 0], [.1, 1], [.9, 1], [1, 0]].forEach(([at, v]) => f.addColorStop(at, `rgba(0,0,0,${v})`));
      sx.fillStyle = f;
      sx.fillRect(0, 0, W / 2, H / 2);
    }
    sx.globalCompositeOperation = "source-over";
    map.needsUpdate = halo.needsUpdate = true;
    l.color.set(look.a).lerp(c.set(look.b), .28);
  }
  paint();
  return {
    g, l, map, hits, rgb, look, label: [4.95, 6.75, .6], at: new THREE.Vector3(4.95, 7.56, .3),
    get power() { return power; },
    set(key, value) {
      look[key] = value;
      try { window.localStorage.setItem(STORE, JSON.stringify(look)); } catch (_) { }
      paint();
    },
    tick(T, level, still) {
      power = level;
      tubes.forEach((q, i) => {
        const beat = look.blink && !still ? (Math.floor(T * 1.6) % 4 === i * 2 ? .06 : 1) : 1;
        q.k += (Math.min(1, level * beat) - q.k) * .3;
        q.t.material.uniforms.uK.value = q.k;
      });
      glow.material.opacity = level * .62 * (tubes[0].k + tubes[1].k) / 2;
    },
    lit: i => tubes[i].k,
    dispose() { map.dispose(); halo.dispose(); },
  };
}
