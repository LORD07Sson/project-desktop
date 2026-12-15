import * as THREE from "three";
import { lit, mesh, dice, canvas, tex, DISPLAY } from "./night-kit.js";
import { stage, rnd, ease, ramp, TAU, GLOW_VS } from "./night-stage.js";
import { strand, ROWS } from "./night-props.js";
import { SHELF } from "./night-tv.js";
import { SOFA } from "./night-sofa.js";
import { keepClear } from "./night-vac.js";
import { tree } from "./night-tree.js";

const TOP = SHELF[2];
const open = p => p[1] > 4 || Math.abs(p[0] - .9) > .42;
const HATS = {
  spring: ["wreath", [0, .225, -.005], [-.1, .2, -.1], .98],
  summer: ["straw", [.01, .225, -.03], [-.16, .25, -.16], .8],
  autumn: ["beanie", [.008, .185, -.02], [-.14, .15, -.1], .94],
  halloween: ["witch", [.012, .222, -.02], [-.14, .2, -.16], .84],
};

export function catHat({ kit, season }) {
  if (!kit.season || !HATS[season]) return null;
  const [name, at, turn, s] = HATS[season], m = kit.make(name, null, ...at, s);
  m.rotation.set(...turn);
  return m;
}

const BREW_FS = `uniform float uT,uK;varying vec3 vP,vN,vV;
float h(vec2 p){return fract(sin(dot(p,vec2(41.3,289.1)))*43758.5);}
float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}
void main(){float r=length(vP.xz),a=atan(vP.z,vP.x)+uT*.35+3.*exp(-r*5.);vec2 q=vec2(cos(a),sin(a))*r*9.;float k=n(q+n(q*1.7-uT*.4)*1.6);gl_FragColor=vec4(mix(vec3(.06,.32,.015),vec3(.5,1.25,.14),k*k)*uK,1.);}`;
const BUBBLE_VS = "varying vec3 vN,vV;void main(){vec4 p=modelViewMatrix*instanceMatrix*vec4(position,1.);vN=normalize(mat3(modelViewMatrix)*normal);vV=normalize(-p.xyz);gl_Position=projectionMatrix*p;}";
const BUBBLE_FS = "varying vec3 vN,vV;void main(){vec3 n=normalize(vN);float f=clamp(dot(n,normalize(vV)),0.,1.);gl_FragColor=vec4(vec3(.3,.95,.1)*(.35+pow(1.-f,2.)*1.5)+vec3(.8)*smoothstep(.93,.98,dot(n,normalize(vec3(-.4,.7,.6)))),1.);}";
const GLASS_FS = "uniform vec3 uC;uniform float uK;varying vec3 vP,vN,vV;void main(){float f=1.-clamp(abs(dot(normalize(vN),normalize(vV))),0.,1.);gl_FragColor=vec4(uC*uK*(.22+f*f*1.6)+vec3(.05,.055,.06)*f,1.);}";

function spring(S, tvTop) {
  const { kit } = S, { rr } = dice(31), pink = ["#ffffff", "#ffe6ef", "#ffcfe0", "#ffbcd4"];
  const blow = S.drift("petal", { n: 120, size: [.075, .125], colors: pink, fall: .5, sway: .55 });
  S.many("petal", Array.from({ length: 110 }, (_, i) => ({ p: [i < 34 ? 9 + rr(-1.4, 1.2) : rr(-8, 8.6), .008 + i * .0002, i < 34 ? 1.6 + rr(-.5, 1.4) : rr(1.6, 7)], r: [rr(-.12, .12), rr(0, TAU), rr(-.12, .12)], s: rr(.08, .12) })), S.front, pink);

  const vase = S.live([9.72, 0, 1], { ry: .35 }, "sakura"), bloom = S.many("blossom", kit.meta("sakura").at.map(([x, y, z, a, b, c, s], i) => ({ p: [x, y, z], d: [a, b, c], s, spin: i })), vase, pink);
  let shake = 0;
  S.ticks.push((T, dt) => {
    shake = Math.max(0, shake - dt * .9);
    bloom.rotation.z = Math.sin(T * .7) * .004 + Math.sin(T * 26) * .012 * shake;
    bloom.position.x = Math.sin(T * 31) * .01 * shake;
  });
  S.hot("sakura", vase, [-.35, 2.1, .1, 2.4, 3.2, 1.1], sfx => { shake = 1; blow(9.1, 3.1, 1.5, 44, .8); sfx("rustle"); });
  S.solid(0, { x: 9.72, y: .55, z: 1, kind: 1, hx: .36, color: [.05, .16, .22] });

  const bed = S.live([-4.75, 0, 3.45], { ry: .22, floor: 1 }, "box"), tulips = new THREE.Group(), stems = kit.make("tulips", null, 0, -.3);
  tulips.position.y = .3;
  tulips.add(stems);
  bed.add(tulips);
  S.solid(1, { x: -4.75, y: .17, z: 3.45, hx: .51, hy: .17, hz: .24, yaw: .22, color: [.4, .24, .12] });
  const N = 60, can = S.live([-3.72, 0, 3.95], { ry: 2.75, floor: 1 }, "wcan"), drops = new THREE.InstancedMesh(new THREE.SphereGeometry(.011, 8, 6).scale(1, 2, 1), new THREE.MeshStandardMaterial({ color: "#bfe4ff", roughness: .05, emissive: "#3d7fb0", emissiveIntensity: .6 }), N);
  const o = new THREE.Object3D(), rose = new THREE.Vector3(), seeds = Array.from({ length: N }, (_, i) => [i / N, rr(-.07, .07), rr(-.05, .05)]);
  drops.layers.set(1);
  drops.frustumCulled = false;
  S.front.add(drops);
  let pour = 9, grow = 0;
  S.ticks.push((T, dt) => {
    pour = Math.min(9, pour + dt);
    const up = ramp(0, .8, pour) * (1 - ramp(3.2, 4.1, pour)), tip = ramp(.7, 1.2, pour) * (1 - ramp(2.8, 3.2, pour));
    can.position.set(-3.72 - .18 * up, .98 * up, 3.95 - .42 * up);
    can.rotation.set(0, 2.75 + .2 * up, -.62 * tip);
    grow += ((pour > 1.5 && pour < 8 ? 1 : 0) - grow) * (1 - Math.exp(-dt * 2));
    tulips.scale.set(1 + grow * .05, 1 + grow * .16, 1 + grow * .05);
    tulips.rotation.set(Math.sin(T * .9) * .018, 0, Math.sin(T * 1.2) * .022 + Math.sin(T * 13) * .02 * tip);
    drops.visible = pour > 1.1 && pour < 3.4;
    if (!drops.visible) return;
    can.updateWorldMatrix(true, false);
    rose.set(.54, .46, 0).applyMatrix4(can.matrixWorld);
    seeds.forEach(([a, x, z], i) => {
      const t = ((pour - 1.1) * 1.7 + a) % 1, y = rose.y - .05 - t * t * 1.1;
      o.position.set(rose.x + x * (1 + t) - .24 * t, y, rose.z + z * (1 + t));
      o.scale.setScalar(y > .34 && pour - 1.1 > a * .5 && pour < 3 + t * .4 ? 1 : 0);
      o.updateMatrix();
      drops.setMatrixAt(i, o.matrix);
    });
    drops.instanceMatrix.needsUpdate = true;
  });
  const water = sfx => { if (pour < 4.2) return; pour = 0; sfx("water"); };
  S.hot("tulips", bed, [0, .45, 0, 1.05, .9, .55], water);
  S.hot("wcan", can, [.06, .28, 0, 1, .6, .42], water);

  const shade = S.live([3.05, .52, 2.95], { floor: 1, s: .86 }), top = S.live([0, 0, 0], { in: shade, paint: { accent: ["#9c222b", .7], paper: ["#b5a98e", .8] } }, "wagasa");
  shade.rotation.set(.83, -1.18, 0, "YXZ");
  let spin = 0;
  S.ticks.push((T, dt) => { spin *= Math.exp(-dt * .9); top.rotation.y += dt * spin; });
  S.hot("wagasa", shade, [0, .2, 0, 1.6, .4, 1.6], sfx => { spin = 11; blow(3, .8, 3.5, 16, .6); sfx("whoosh"); });
  S.solid(1, { x: 3.1, y: .42, z: 2.95, kind: 1, hx: .3, color: [.5, .06, .07] });
  keepClear([[-4.75, 3.45, .6], [-3.72, 3.95, .3], [3.1, 3, .8]]);

  S.put("house", [4.3, TOP, .9], { ry: .22 });
  const nudgeDango = S.sway("dango", [6.35, TOP, .98], { ry: -.16, s: 1.15 }, 1);
  S.hot("dango", S.all, [6.35, TOP + .12, .98, .8, .26, .42], sfx => { nudgeDango(); sfx("bite"); });
  S.solid(0, { x: 4.3, y: 6.44, z: .9, hx: .18, hy: .24, hz: .16, yaw: .22, color: [.5, .34, .2] });
  S.solid(0, { x: 6.35, y: 6.3, z: .98, hx: .36, hy: .07, hz: .17, yaw: -.16, color: [.4, .2, .24] });
  const bird = S.live([4.72, TOP, 1.1], { ry: .4, paint: { gold: ["#d39a26", .8], paper: ["#b9b0a0", .8], shell: ["#3f7fb8", .75] } }, "bird"), wings = [-1, 1].map(s => { const w = S.live([s * .074, .135, .03], { in: bird }, "birdwing"); w.userData.s = s; return w; });
  const spots = [[4.72, TOP, 1.1], [4.32, TOP + .535, .86], [5.45, TOP, 1.08], [4.02, TOP, 1.16]];
  let at = 0, hop = 1, from = spots[0], to = spots[0], idle = 6, sing = 0;
  const jump = () => { from = spots[at]; at = (at + 1 + Math.floor(Math.random() * (spots.length - 1))) % spots.length; to = spots[at]; hop = 0; };
  S.ticks.push((T, dt) => {
    idle -= dt;
    sing = Math.max(0, sing - dt);
    if (idle < 0 && hop >= 1) { jump(); idle = rnd(5, 12); }
    const far = Math.hypot(to[0] - from[0], to[1] - from[1]);
    hop = Math.min(1, hop + dt / (.32 + far * .5));
    const k = ease(hop), fly = Math.sin(hop * Math.PI), voice = Math.min(1, sing * 3);
    bird.position.set(from[0] + (to[0] - from[0]) * k, from[1] + (to[1] - from[1]) * k + fly * (.12 + far * .16), from[2] + (to[2] - from[2]) * k);
    const turn = hop < 1 ? Math.atan2(to[0] - from[0], .35) : Math.sin(T * .6) * .5 + Math.sign(Math.sin(T * 1.7)) * .35;
    bird.rotation.y += (turn - bird.rotation.y) * (1 - Math.exp(-dt * 12));
    bird.rotation.x = -.12 * Math.sin(sing * 16) * voice + fly * .25;
    bird.scale.y = 1 + .03 * Math.sin(T * 3) + .06 * Math.sin(sing * 22) * voice;
    wings.forEach(w => { w.rotation.z = w.userData.s * (.12 + fly * (1.1 + .7 * Math.sin(T * 42)) + .12 * Math.sin(sing * 30) * voice); });
  });
  S.hot("bird", bird, [0, .11, 0, .26, .28, .3], sfx => { sing = .8; if (hop >= 1) jump(); idle = rnd(5, 10); sfx("chirp"); });

  const pole = S.live([9.12, 9.3, .35]);
  pole.add(mesh(new THREE.CylinderGeometry(.022, .026, 2.5, 12), lit({ color: "#b98f55", roughness: .5 }), 0, -.95, 0), mesh(new THREE.SphereGeometry(.05, 18, 12), lit({ color: "#d9a83c", roughness: .3, metalness: .8 }), 0, -2.2, 0));
  [[null, 8.42, .82, 0], [{ shell: ["#2f6fc4", .7], panel: ["#8db8e8", .7] }, 7.62, .7, 2]].forEach(([paint, y, s, ph], i) => {
    const f = S.live([9.18, y, .35], { s, paint }, "koi");
    let kick = 0;
    S.wave(f.children[0], (p, q, T) => {
      for (let j = 0; j < p.length; j += 3) {
        const x = q[j], a = x * x * .5 * (1 + kick);
        p[j + 1] = q[j + 1] + Math.sin(T * 2.1 - x * 3.4 + ph) * .1 * a - .07 * x * x;
        p[j + 2] = q[j + 2] + Math.sin(T * 2.7 - x * 4.2 + ph) * .17 * a;
      }
    });
    S.ticks.push((T, dt) => { kick = Math.max(0, kick - dt * .8); f.rotation.y = Math.sin(T * .5 + ph) * .14 + .1; f.rotation.z = Math.sin(T * .8 + ph) * .05; });
    S.hot(`koi${i}`, f, [.8, 0, 0, 1.7, .5, .4], sfx => { kick = 2.2; sfx("whoosh"); });
  });

  [[null, -4.7, 1.25, 3.7], [{ accent: ["#7fb8ff", .6], button: ["#4a86e0", .6] }, 8.6, 3.4, 2.1], [{ accent: ["#fff3d9", .6], button: ["#ffd36b", .6] }, 2.7, 1.5, 3.4]].forEach(([paint, cx, cy, cz], i) => {
    const b = S.live([cx, cy, cz]), was = new THREE.Vector3(), sides = [-1, 1].map(s => { const w = S.live([0, 0, 0], { in: b, paint }, "flywing"); w.children[0].scale.x = s; w.userData.s = s; return w; });
    b.add(mesh(new THREE.CapsuleGeometry(.008, .07, 4, 8).rotateX(Math.PI / 2), lit({ color: "#1a1016", roughness: .6 })));
    S.ticks.push(T => {
      const t = T * .42 + i * 9, f = .35 + .95 * Math.abs(Math.sin(T * (8.5 + i)));
      was.copy(b.position);
      b.position.set(cx + Math.sin(t * 1.3) * .9 + Math.sin(t * 2.9) * .22, cy + Math.sin(t * 2.1) * .28 + Math.sin(T * 7 + i) * .03, cz + Math.cos(t * 1.7) * .5);
      const dx = b.position.x - was.x, dz = b.position.z - was.z;
      if (Math.hypot(dx, dz) > 1e-5) b.rotation.y = Math.atan2(-dx, -dz);
      sides.forEach(w => { w.rotation.z = w.userData.s * f; });
    });
  });

  const vine = lit({ color: "#5c8a45", roughness: .8 }), buds = [];
  ROWS.forEach(y => {
    const line = strand(y);
    S.all.add(mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(line.filter((_, i) => i % 2 === 0).map(p => new THREE.Vector3(p[0], p[1] + .01, p[2]))), 150, .014, 6), vine));
    line.forEach((p, i) => { if (i % 2 === 0 && open(p)) buds.push({ p: [p[0] + rr(-.04, .04), p[1] + rr(-.02, .03), p[2] + .03], d: [rr(-.5, .5), rr(-.2, .5), 1], s: rr(.17, .27), spin: rr(0, 6) }); });
  });
  S.many("blossom", buds, S.all, ["#f3b6cb", "#e893b1", "#f7cfdd", "#e27d9f"]);
  const t3 = tvTop(3);
  if (t3) {
    const nudgeBonsai = S.sway("bonsai", [t3[0] - .78, t3[1], t3[2] + .34], { ry: .24, s: 1.12 }, 1.1);
    S.hot("bonsai", S.all, [t3[0] - .78, t3[1] + .32, t3[2] + .34, .58, .66, .44], sfx => { nudgeBonsai(); blow(t3[0] - .78, t3[1] + .5, t3[2] + .38, 18, .65); sfx("rustle"); });
  }
  const teaG = S.live([6.96, TOP, .98], { ry: -.22, s: .96 }, "teapot");
  const teaSteam = S.puffs(teaG, [.16, .12, 0], { n: 6, color: "#e6f5ec", size: .24, rise: .45, spread: .08, alpha: .18 });
  S.hot("teapot", teaG, [0, .18, 0, .58, .38, .38], sfx => { teaSteam.boost = 1.6; sfx("sip"); });
  return { name: "sprouts", s: 1.05, ry: .1, snd: "rustle", h: .4, w: .42 };
}

function summer(S, tvTop) {
  const { kit } = S, { rr } = dice(12);
  const nudgeSurf = S.sway("surf", [9.78, .02, .62], { rx: -.1, ry: -.3, rz: -.05 }, 0.5);
  S.hot("surf", S.all, [9.78, 1.7, .5, .9, 3.4, .6], sfx => { nudgeSurf(); sfx("drum"); });
  S.put("palm", [-9.75, 0, .55], { ry: .6, s: 1.25 });
  S.solid(0, { x: 9.76, y: 1.65, z: .48, hx: .34, hy: 1.6, hz: .06, yaw: -.3, color: [.62, .5, .42] });
  S.solid(0, { x: -9.75, y: .34, z: .55, kind: 1, hx: .4, color: [.6, .54, .46] });

  S.put("fan", [-4.72, 0, 3.4], { ry: .5, floor: 1 });
  S.solid(1, { x: -4.72, y: .045, z: 3.4, hx: .27, hy: .05, hz: .27, color: [.2, .5, .46] });
  S.solid(1, { x: -4.72, y: .95, z: 3.42, hx: .3, hy: .3, hz: .07, yaw: .5, color: [.35, .42, .42] });
  const head = S.live([-4.72, .95, 3.4], { floor: 1 }), tilt = S.live([0, 0, 0], { in: head, rx: -.08 }, "fanhead"), blade = kit.make("fanblade"), strips = [];
  tilt.add(blade);
  for (const [x, c] of [[-.12, "#ff5c6c"], [.02, "#ffd23d"], [.15, "#2fa8b5"]]) {
    const g = new THREE.PlaneGeometry(.03, .5, 1, 14).translate(0, -.25, 0), m = mesh(g, lit({ color: c, roughness: .6, side: THREE.DoubleSide }), x, .05 + Math.abs(x) * .4, .122);
    m.frustumCulled = false;
    tilt.add(m);
    strips.push([g, g.attributes.position.array.slice(), x * 40]);
  }
  let speed = 1, vel = 6, turn = 0;
  S.ticks.push((T, dt) => {
    vel += ([0, 8, 15, 25][speed] - vel) * (1 - Math.exp(-dt * (speed ? 1.6 : .9)));
    blade.rotation.z -= vel * dt;
    turn += dt * (speed ? .55 : 0);
    head.rotation.y = .42 + Math.sin(turn) * .62;
    const w = Math.min(1, vel / 16);
    strips.forEach(([g, base, ph]) => {
      const p = g.attributes.position;
      for (let i = 0; i < p.count; i++) {
        const l = -base[i * 3 + 1], a = w * 1.25 * Math.min(1, l * 5);
        p.setXYZ(i, base[i * 3] + Math.sin(T * 11 + ph - l * 9) * .05 * l * w, -l * Math.cos(a) + Math.sin(T * 17 + ph - l * 13) * .09 * l * w, l * Math.sin(a) + .004);
      }
      p.needsUpdate = true;
      g.computeVertexNormals();
    });
  });
  S.hot("fan", S.front, [-4.72, .72, 3.4, .85, 1.35, .6], sfx => { speed = (speed + 1) % 4; sfx("lamp"); });

  const chest = S.live([2.95, 0, 3], { ry: -.32, floor: 1 }, "cooler"), sodas = [[-.24, .06, .22, -.18], [-.05, -.08, -.14, .1], [.2, .03, .1, .24], [.3, -.12, -.2, -.1]].map(([x, z, a, r], i) => ({ b: S.live([x, .3, z], { rx: a, rz: r, in: chest, paint: [null, { shell: ["#ffb3c6", .06] }, { shell: ["#b9e58a", .06] }, null][i] }, "soda"), t: 9, a, r }));
  let round = 0;
  S.ticks.push((T, dt) => sodas.forEach(q => {
    q.t += dt;
    const k = q.t < 1.1 ? Math.sin(q.t / 1.1 * Math.PI) : 0;
    q.b.position.y = .3 + k * .62;
    q.b.rotation.set(q.a * (1 - k), q.t < 1.1 ? ease(q.t / 1.1) * TAU : 0, q.r * (1 - k));
  }));
  S.hot("cooler", chest, [0, .42, -.05, 1, .85, .72], sfx => { const q = sodas[round++ % sodas.length]; if (q.t < 1.1) return; q.t = 0; sfx("sip"); });
  S.solid(1, { x: 2.95, y: .23, z: 3, hx: .43, hy: .23, hz: .25, yaw: -.32, color: [.06, .2, .5] });
  S.put("flops", [1.15, .034, 4.35], { ry: -.5, floor: 1 });
  keepClear([[-4.72, 3.4, .36], [2.95, 3, .56], [1.15, 4.35, .25]]);

  const nudgePine = S.sway("pine", [4.3, TOP, .95], { ry: .1, s: .82 }, 2.2);
  const nudgeBucket = S.sway("bucket", [6.3, TOP, .98], { ry: -.2, s: .98 }, 2.2);
  S.hot("pine", S.all, [4.3, TOP + .3, .95, .4, .62, .4], sfx => { nudgePine(); sfx("drum"); });
  S.hot("bucket", S.all, [6.3, TOP + .2, .98, .8, .42, .4], sfx => { nudgeBucket(); sfx("drum"); });
  S.solid(0, { x: 4.3, y: 6.38, z: .95, kind: 1, hx: .16, color: [.5, .3, .06] });
  S.solid(0, { x: 6.3, y: 6.32, z: .98, kind: 1, hx: .14, color: [.5, .1, .13] });

  const shine = [], cords = [], cord = lit({ color: "#1a1016", roughness: .8 }), lamp = { p: { x: 9.7, y: 7.6, z: .75 }, u: { x: .2, y: 0, z: .1 }, v: { x: 0, y: .55, z: 0 }, c: [0, 0, 0], both: true }, red = S.bulb(S.all, "#ff8a5a", 5, 4, [9.7, 7.6, 1.2]);
  let on = true, lumen = 1;
  [[9.45, 8.35, .5, .98], [10.25, 7.62, .25, .9], [9.5, 6.95, .7, .86]].forEach(([x, y, z, s], i) => {
    const g = S.live([x, 9.35, z]), b = S.live([0, y - 9.35, 0], { in: g, s }, "chochin"), { m, u } = S.skin("chochin", k => k === "shell" || k === "paper", i % 2 ? "#ffd9a0" : "#ff7a4a", 1, .8);
    b.add(m);
    g.add(mesh(new THREE.CylinderGeometry(.006, .006, 9.35 - y, 6), cord, 0, (y - 9.35) / 2 + .14, 0));
    S.hot(`chochin${i}`, b, [0, 0, 0, .5, .6, .5], sfx => { on = !on; sfx("lamp"); });
    shine.push(u);
    cords.push(g);
  });
  S.lamps.push(lamp);
  S.ticks.push((T, dt, air) => {
    lumen += ((on ? air.late ? 1 : .45 : 0) - lumen) * (1 - Math.exp(-dt * 5));
    shine.forEach((u, i) => { u.uK.value = lumen * (.82 + .04 * Math.sin(T * 5 + i * 2)); });
    lamp.c = [16 * lumen, 6.4 * lumen, 2.2 * lumen];
    red.intensity = 6 * lumen;
    cords.forEach((g, i) => { g.rotation.z = Math.sin(T * .9 + i * 1.7) * .022; g.rotation.x = Math.sin(T * .7 + i) * .016; });
  });

  [[-3.46, .95], [3.46, .9]].forEach(([x, s], i) => {
    const g = S.live([x, 6.02, 1.43], { s }), tag = S.live([0, -.3, 0], { in: g }, "furintag");
    g.add(kit.make("furin", null, 0, -.36, 0), mesh(new THREE.CylinderGeometry(.0035, .0035, .24, 5), cord, 0, -.11, 0));
    let a = 0, v = 0, b = 0, w = 0;
    S.ticks.push((T, dt) => {
      const wind = Math.sin(T * .8 + i * 2) * .25 + Math.sin(T * 2.3 + i) * .12;
      v += (-a * 34 - v * .9 + wind) * dt;
      a += v * dt;
      w += ((a - b) * 46 - w * 1.7 + wind * 2.5) * dt;
      b += w * dt;
      g.rotation.z = a;
      tag.rotation.set(0, Math.sin(T * 1.3 + i) * .6, b - a);
    });
    S.hot(`furin${i}`, g, [0, -.55, 0, .34, 1.05, .3], sfx => { v += (Math.random() > .5 ? 1 : -1) * 1.9; sfx("furin"); });
  });

  const R = .3, ball = S.live([-6, R, 2.5], { floor: 1 }, "beach"), B = { x: -6, y: R, z: 2.5, vx: 0, vy: 0, vz: 0 }, roll = new THREE.Quaternion(), axis = new THREE.Vector3(), shadow = S.solid(1, { x: -6, y: R, z: 2.5, kind: 1, hx: R, color: [.6, .45, .35] });
  const walls = [[-4.72, 3.4, .34], [2.95, 3, .56], [SOFA.x, SOFA.z, 1.1], [SOFA.x + .4, SOFA.z - .9, .7], [SOFA.x - .4, SOFA.z + .9, .7], [-.86, 1.6, .4]];
  const push = (x, z, r, p = 0) => {
    const dx = B.x - x, dz = B.z - z, d = Math.hypot(dx, dz) || .001;
    if (d > r + R || B.y > 1) return;
    const nx = dx / d, nz = dz / d, k = B.vx * nx + B.vz * nz;
    B.x = x + nx * (r + R);
    B.z = z + nz * (r + R);
    if (k < 0) { B.vx -= 1.7 * k * nx; B.vz -= 1.7 * k * nz; }
    if (k < p) { B.vx += nx * p; B.vz += nz * p; }
  };
  S.ticks.push((T, dt, air) => {
    const drag = Math.exp(-dt * (B.y > R + .01 ? .15 : .75));
    B.vy -= 9.8 * dt;
    B.vx *= drag;
    B.vz *= drag;
    B.x += B.vx * dt;
    B.y += B.vy * dt;
    B.z += B.vz * dt;
    if (B.y < R) { B.y = R; B.vy = Math.abs(B.vy) > .6 ? -B.vy * .68 : 0; }
    if (B.x < -6.6 || B.x > 6.8) { B.x = Math.max(-6.6, Math.min(6.8, B.x)); B.vx *= -.75; }
    if (B.z < 1.75 || B.z > 6) { B.z = Math.max(1.75, Math.min(6, B.z)); B.vz *= -.75; }
    walls.forEach(w => push(...w));
    if (air.vac) push(air.vac.x, air.vac.z, .5, .5);
    const v = Math.hypot(B.vx, B.vz);
    if (v > .002) ball.quaternion.premultiply(roll.setFromAxisAngle(axis.set(B.vz / v, 0, -B.vx / v), v * dt / R));
    ball.position.set(B.x, B.y, B.z);
    Object.assign(shadow, { x: B.x, y: B.y, z: B.z });
  });
  S.hot("beach", ball, [0, 0, 0, .62, .62, .62], sfx => {
    const a = (B.x > 0 ? Math.PI : 0) + rnd(-.5, .5);
    B.vx = Math.cos(a) * rnd(2.6, 3.8);
    B.vz = Math.sin(a) * 1.6 + (B.z < 3 ? .7 : -.7);
    B.vy = rnd(3, 4.4);
    sfx("step");
  });

  const flags = ROWS.flatMap(y => strand(y).filter((p, i) => i % 2 === 0 && i && i < 64 && open(p))), o = new THREE.Object3D(), pal = ["#e84f60", "#d3c6ae", "#26929e", "#e0a92c", "#e2733a"].map(c => new THREE.Color(c));
  const cloth = S.swarm(new THREE.ShapeGeometry(new THREE.Shape([[-.12, 0], [.12, 0], [0, -.27]].map(p => new THREE.Vector2(...p)))), lit({ roughness: .75, side: THREE.DoubleSide }), flags.length, .75);
  flags.forEach((_, i) => cloth.setColorAt(i, pal[i % 5]));
  S.all.add(cloth);
  S.ticks.push(T => {
    flags.forEach((p, i) => { o.position.set(p[0], p[1] + .005, p[2] - .012); o.rotation.set(Math.sin(T * 1.7 + i * .5) * .16 + .05, 0, Math.sin(T * 1.1 + i * .8) * .05); o.updateMatrix(); cloth.setMatrixAt(i, o.matrix); });
    cloth.instanceMatrix.needsUpdate = true;
  });

  const N = 46, pos = new Float32Array(N * 3), col = new Float32Array(N * 3), bugs = Array.from({ length: N }, () => [rr(-10, 10), rr(.5, 8.5), rr(2, 9), rr(0, 50), rr(.5, 1.3)]), geo = new THREE.BufferGeometry().setAttribute("position", new THREE.BufferAttribute(pos, 3)).setAttribute("color", new THREE.BufferAttribute(col, 3));
  const flies = new THREE.Points(geo, new THREE.PointsMaterial({ map: S.dot, size: .16, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false }));
  flies.layers.set(1);
  flies.frustumCulled = false;
  S.all.add(flies);
  S.ticks.push((T, dt, air) => {
    flies.visible = air.late;
    if (!air.late) return;
    bugs.forEach(([x, y, z, p, w], i) => {
      const t = T * .22 * w + p, k = Math.max(0, Math.sin(T * 1.2 * w + p * 3)) ** 2.4;
      pos.set([x + Math.sin(t * 1.7) * 1.1, y + Math.sin(t * 2.3) * .6, z + Math.cos(t * 1.3) * .9], i * 3);
      col.set([1.1 * k, 1.5 * k, .32 * k], i * 3);
    });
    geo.attributes.position.needsUpdate = geo.attributes.color.needsUpdate = true;
  });
  const nudgeCock = S.sway("cocktail", [5.52, TOP, 1], { ry: -.14, s: 1.02 }, 1.5);
  S.hot("cocktail", S.all, [5.52, TOP + .24, 1, .36, .5, .36], sfx => { nudgeCock(); sfx("sip"); });
  const nudgeIce = S.sway("shavedice", [6.94, TOP, .98], { ry: -.18, s: 1.02 }, 1.3);
  S.hot("shavedice", S.all, [6.94, TOP + .2, .98, .4, .44, .4], sfx => { nudgeIce(); sfx("bite"); });
  const t3 = tvTop(3);
  if (t3) {
    const nudgeConch = S.sway("shellconch", [t3[0] - .78, t3[1], t3[2] + .44], { rx: .14, ry: .22, s: 1.24 }, 1.2);
    S.hot("shellconch", S.all, [t3[0] - .78, t3[1] + .12, t3[2] + .44, .54, .28, .36], sfx => { nudgeConch(); sfx("whoosh"); });
  }
  return { name: "melon", s: 1, ry: -.2, snd: "bite", h: .5, w: .36 };
}

function autumn(S, tvTop) {
  const { kit } = S, { rr } = dice(44), fire = ["#d9541e", "#e8892b", "#b8321a", "#f0b33a", "#a8461a", "#d9741e"];
  const blow = S.drift("leaf", { n: 84, size: [.15, .25], colors: fire, fall: .62, sway: .8, lie: .014 });
  S.many("leaf", Array.from({ length: 96 }, (_, i) => ({ p: [rr(-8, 8.6), .01 + i * .0006, rr(1.6, 7)], r: [rr(-.14, .14), rr(0, TAU), rr(-.14, .14)], s: rr(.15, .24) })), S.front, fire);

  const nudgeCoat = S.sway("coat", [9.7, 0, .75], { ry: -.3, s: 1.02 }, 0.4);
  S.hot("coat", S.all, [9.7, 1.65, .85, 1, 3.2, .7], sfx => { nudgeCoat(); sfx("rustle"); });
  S.solid(0, { x: 9.7, y: 1.85, z: .88, hx: .3, hy: .7, hz: .13, yaw: -.3, color: [.6, .36, .05] });

  const nudgeHarvest = S.sway("harvest", [2.85, 0, 3.05], { ry: -.28, floor: 1 }, 0.8);
  const nudgeSquash = S.sway("squash", [4.1, 0, 2.55], { ry: .1, floor: 1 }, 0.8);
  S.hot("harvest", S.front, [2.85, .35, 3.05, 1.05, .75, .7], sfx => { nudgeHarvest(); sfx("bite"); });
  S.hot("squash", S.front, [4.15, .25, 2.65, 1.1, .5, .7], sfx => { nudgeSquash(); sfx("drum"); });
  S.solid(1, { x: 2.85, y: .24, z: 3.05, hx: .48, hy: .24, hz: .29, yaw: -.28, color: [.36, .13, .06] });
  S.solid(1, { x: 4.1, y: .22, z: 2.55, kind: 1, hx: .27, color: [.5, .18, .04] });

  const X = -4.75, Z = 3.55;
  S.many("leaf", Array.from({ length: 300 }, (_, i) => {
    const a = i * 2.39996, q = Math.sqrt((i + .5) / 300), c = Math.cos(a) * q, n = Math.sin(a) * q;
    return { p: [X + c * .98, .02 + .44 * (1 - q * q) ** 1.15 + rr(-.02, .04), Z + n * .68], d: [c * 1.1 + rr(-.6, .6), 1, n * .9 + rr(-.6, .6)], spin: rr(0, TAU), s: rr(.17, .27) };
  }), S.front, fire);
  S.solid(1, { x: X, y: .1, z: Z, hx: .6, hy: .13, hz: .42, color: [.45, .17, .04] });
  const hog = S.live([X, 0, Z], { floor: 1 }, "hog");
  let out = 0, goal = 0, wait = 4, sniff = 0;
  S.ticks.push((T, dt) => {
    wait -= dt;
    if (wait < 0) { goal = 1 - goal; wait = goal ? rnd(6, 11) : rnd(5, 12); }
    out += (goal - out) * (1 - Math.exp(-dt * 2.6));
    sniff = Math.max(0, sniff - dt);
    hog.position.set(X + .12 + out * .06, .05 + out * .06 + Math.abs(Math.sin(sniff * 11)) * .05 * Math.min(1, sniff), Z + .1 + out * .42);
    hog.rotation.set(-.12 * out + Math.sin(T * 6.5) * .02 * out, .25 + Math.sin(T * .8) * .28 * out, 0);
    hog.scale.setScalar(.92 * (1 + Math.sin(T * 2.6) * .008));
  });
  S.hot("hog", S.front, [X, .34, Z + .1, 1.7, .7, 1.2], sfx => { blow(X, .45, Z + .1, 34, .95); goal = 1; wait = rnd(7, 11); sniff = 1.2; sfx("rustle"); });
  const nudgeBoots = S.sway("boots", [-3.62, 0, 4.2], { ry: .5, floor: 1, s: .92 }, 1.5);
  S.hot("boots", S.front, [-3.62, .22, 4.2, .55, .46, .45], sfx => { nudgeBoots(); sfx("step"); });
  keepClear([[X, Z, 1], [2.85, 3.05, .66], [4.1, 2.55, .6]]);

  S.put("lantern", [4.3, TOP, .95], { ry: .3, s: .86 });
  const house = S.live([4.3, TOP, .95], { ry: .3, s: .86 }), glass = new THREE.Mesh(kit.geometry("globe"), new THREE.ShaderMaterial({ uniforms: { uC: { value: new THREE.Color("#ffb45a") }, uK: { value: .3 } }, vertexShader: GLOW_VS, fragmentShader: GLASS_FS, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false }));
  glass.layers.set(1);
  house.add(glass);
  const wick = S.flame(house, [0, .178, 0], .15), lamp = { p: { x: 4.3, y: 6.45, z: 1.12 }, u: { x: .1, y: 0, z: 0 }, v: { x: 0, y: .1, z: 0 }, c: [0, 0, 0], both: true }, warm = S.bulb(house, "#ffa044", 3, 3, [0, .3, .3]);
  S.lamps.push(lamp);
  S.ticks.push(() => {
    const k = wick.k * wick.flick;
    glass.material.uniforms.uK.value = .4 * k;
    lamp.c = [58 * k, 25 * k, 7 * k];
    warm.intensity = 4 * k;
  });
  S.hot("lantern", S.all, [4.3, TOP + .3, .95, .36, .62, .34], sfx => { wick.goal = 1 - wick.goal; sfx("lamp"); });

  const nudgeShrooms = S.sway("shrooms", [5.86, TOP, .95], { ry: -.12, s: .98 }, 1.3);
  S.hot("shrooms", S.all, [5.86, TOP + .22, .95, .76, .45, .4], sfx => { nudgeShrooms(); sfx("rustle"); });
  S.solid(0, { x: 5.86, y: 6.3, z: .95, hx: .32, hy: .1, hz: .1, yaw: -.12, color: [.2, .13, .08] });
  S.put("pie", [6.76, TOP, 1], { ry: .3, rx: .05 });
  const aroma = S.puffs(S.all, [6.76, TOP + .12, 1], { n: 7, color: "#e9e2f2", size: .34, rise: .6, spread: .13, alpha: .16 });
  S.hot("pie", S.all, [6.76, TOP + .1, 1, .62, .24, .6], sfx => { aroma.boost = 1.6; sfx("bite"); });
  S.put("ring", [10.75, 7.75, -2.02], { s: 1.12, rz: .2 });

  S.many("leaf", ROWS.flatMap(y => strand(y).filter((_, i) => i && i < 64 && i % 2 === 0).flatMap(p => [0, 1].map(k => ({ p: [p[0] + rr(-.06, .06), p[1] + rr(-.03, .02), p[2] + .02 + k * .015], d: [rr(-.45, .45), rr(-.5, .1), 1], spin: Math.PI + rr(-.8, .8), s: rr(.18, .28) })))), S.all, fire);
  const t3 = tvTop(3);
  if (t3) {
    const nudgeAcorn = S.sway("acorns", [t3[0] - .78, t3[1], t3[2] + .44], { rx: .16, ry: .2, s: 1.24 }, 1.1);
    S.hot("acorns", S.all, [t3[0] - .78, t3[1] + .1, t3[2] + .44, .48, .24, .48], sfx => { nudgeAcorn(); sfx("rustle"); });
  }
  const thG = S.live([5.36, TOP, 1.02], { ry: .52, s: .94 }, "thermos");
  const thSteam = S.puffs(thG, [.18, .12, .06], { n: 5, color: "#f2e4d6", size: .22, rise: .42, spread: .06, alpha: .18 });
  S.hot("thermos", thG, [.06, .26, 0, .42, .54, .32], sfx => { thSteam.boost = 1.7; sfx("sip"); });
  return null;
}

function halloween(S, tvTop) {
  const { kit } = S, { rr } = dice(13), o = new THREE.Object3D();
  const pose = { ry: -.26, rz: -.035 }, knock = S.sway("grave", [9.72, 0, .78], pose, .35), stone = knock.g, [c, x] = canvas(512, 600);
  x.textAlign = "center";
  x.fillStyle = "#1d1a24";
  [["СПИ", 64, 130], ["СПОКОЙНО", 64, 204], ["ДЕДЛАЙН", 74, 318], ["СДАЛИ РАНЬШЕ", 38, 440]].forEach(([t, size, y]) => { x.font = `${size}px ${DISPLAY}`; x.fillText(t, 256, y); });
  x.fillRect(176, 362, 160, 8);
  const words = mesh(new THREE.PlaneGeometry(.78, .914), lit({ map: tex(c), transparent: true, roughness: .9, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }), 0, .86, .1125);
  words.layers.set(1);
  stone.add(words);
  S.hot("grave", stone, [0, .8, 0, 1.1, 1.6, .5], sfx => { knock(); sfx("drum"); });
  S.solid(0, { x: 9.72, y: .85, z: .78, hx: .46, hy: .72, hz: .11, yaw: -.26, color: [.26, .25, .31] });

  const broom = S.live([-9.5, 0, 1.15], { s: 1.15, paint: { wood: ["#d99a5c", .6, 0, 1.6] } }, "broom");
  let sweep = 0;
  S.ticks.push((T, dt) => {
    sweep = Math.max(0, sweep - dt * .45);
    const k = Math.sin(sweep * Math.PI);
    broom.position.y = k * .9;
    broom.rotation.set(0, .4 + (sweep ? (1 - sweep) * TAU : 0), .13 + Math.sin(T * 3) * .05 * k);
  });
  S.hot("broom", broom, [0, 1.2, 0, .5, 2.6, .45], sfx => { if (sweep) return; sweep = 1; sfx("whoosh"); });

  const N = 14, pot = S.live([-4.72, 0, 3.4], { ry: .2, floor: 1, s: 1.02 }, "cauldron"), brew = new THREE.Mesh(new THREE.CircleGeometry(.385, 48).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({ uniforms: { uT: { value: 0 }, uK: { value: 1 } }, vertexShader: GLOW_VS, fragmentShader: BREW_FS, toneMapped: false }));
  const slime = S.skin("cauldron", k => k === "accent", "#4cff2a", .32, .6), coal = S.skin("cauldron", k => k === "gold", "#ff5a14", 1.6, .4), bub = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 20, 12, 0, TAU, 0, Math.PI / 2), new THREE.ShaderMaterial({ vertexShader: BUBBLE_VS, fragmentShader: BUBBLE_FS, toneMapped: false }), N);
  const pops = Array.from({ length: N }, () => ({ t: Math.random(), a: rnd(0, TAU), r: rnd(0, .3), s: rnd(.03, .08), w: rnd(.5, 1.1) }));
  brew.position.y = .775;
  brew.layers.set(1);
  bub.layers.set(1);
  bub.frustumCulled = false;
  pot.add(brew, slime.m, coal.m, bub);
  const steam = S.puffs(pot, [0, .8, 0], { n: 10, color: "#4fe03a", size: .62, rise: 1.15, spread: .22, alpha: .1, add: true }), acid = { p: { x: -4.72, y: .98, z: 3.4 }, u: { x: .34, y: 0, z: 0 }, v: { x: 0, y: 0, z: -.34 }, c: [0, 0, 0], both: true, floor: 1 }, green = S.bulb(pot, "#63ff3a", 5, 4, [0, 1.15, .3]);
  S.lamps.push(acid);
  let stir = 0;
  S.ticks.push((T, dt) => {
    stir = Math.max(0, stir - dt * .5);
    const k = .85 + .1 * Math.sin(T * 2.3) + stir * .7;
    brew.material.uniforms.uT.value += dt * (1 + stir * 5);
    brew.material.uniforms.uK.value = k;
    coal.u.uK.value = 1.2 + .5 * Math.sin(T * 3.1) * Math.sin(T * 1.7);
    acid.c = [3.4 * k, 14 * k, 1.5 * k];
    green.intensity = 5 * k;
    pops.forEach((b, i) => {
      b.t += dt * b.w * (1 + stir * 2.4);
      if (b.t > 1) Object.assign(b, { t: 0, a: rnd(0, TAU), r: rnd(0, .3), s: rnd(.03, .085) });
      o.position.set(Math.cos(b.a) * b.r, .772, Math.sin(b.a) * b.r);
      o.rotation.set(0, 0, 0);
      o.scale.setScalar(b.t > .96 ? 0 : b.s * (b.t < .85 ? Math.sin(b.t / .85 * Math.PI / 2) : 1 + (b.t - .85) * 2.4));
      o.updateMatrix();
      bub.setMatrixAt(i, o.matrix);
    });
    bub.instanceMatrix.needsUpdate = true;
  });
  S.hot("cauldron", pot, [0, .5, 0, 1.15, 1.1, 1], sfx => { stir = 1; steam.boost = 2; sfx("bubble"); });
  S.solid(1, { x: -4.72, y: .5, z: 3.4, kind: 1, hx: .4, color: [.03, .03, .035] });

  S.jack("jack_a", [2.9, 0, 3.05], { ry: -.24, s: 1.12, floor: 1 }, 110);
  S.jack("jack_b", [3.95, 0, 2.55], { ry: -.42, s: 1.05, floor: 1 });
  keepClear([[-4.72, 3.4, .6], [2.9, 3.05, .55], [3.95, 2.55, .35]]);

  S.put("books", [4.3, TOP, .92], { ry: .1, s: .84 });
  const head = S.live([4.29, TOP + .13, .95], { s: .78 }, "skull"), jaw = S.live([0, 0, 0], { in: head }, "jaw");
  S.flame(head, [.01, .548, -.04], .16);
  let talk = 0;
  S.ticks.push((T, dt) => {
    talk = Math.max(0, talk - dt);
    const k = Math.min(1, talk * 3), m = Math.abs(Math.sin(talk * 15)) * k;
    jaw.position.y = -m * .035;
    jaw.rotation.x = m * .16;
    head.rotation.set(-.05 * k * Math.sin(talk * 15), .12 + Math.sin(T * .5) * .04 + Math.sin(talk * 7) * .14 * k, Math.sin(talk * 11) * .05 * k);
  });
  S.hot("skull", head, [0, .28, .02, .36, .62, .42], sfx => { talk = 1.3; sfx("teeth"); });
  S.solid(0, { x: 4.29, y: 6.46, z: .95, kind: 1, hx: .13, color: [.5, .46, .38] });

  const vials = [["accent", "#4cff2a"], ["button", "#a04dff"], ["gold", "#ff7a1c"]].map(([k, col]) => { const { m, u } = S.skin("potions", q => q === k, col, .6, .7); S.all.add(S.place(m, [5.82, TOP, .95], { ry: -.08 })); return u; });
  let fizz = 0;
  S.put("potions", [5.82, TOP, .95], { ry: -.08 });
  S.ticks.push((T, dt) => { fizz = Math.max(0, fizz - dt * .6); vials.forEach((u, i) => { u.uK.value = .5 + .14 * Math.sin(T * 1.6 + i * 2) + fizz * (1.2 + Math.sin(T * 12 + i * 2)) * .6; }); });
  S.hot("potions", S.all, [5.82, TOP + .2, .95, .74, .42, .32], sfx => { fizz = 1; sfx("bubble"); });
  const nudgeBowl = S.sway("bowl", [6.78, TOP, .98], { ry: .3, s: .92 }, 1.4);
  S.hot("bowl", S.all, [6.78, TOP + .2, .98, .5, .42, .5], sfx => { nudgeBowl(); sfx("bite"); });
  S.solid(0, { x: 6.78, y: 6.31, z: .98, kind: 1, hx: .16, color: [.25, .14, .16] });

  const ghost = S.live([9.75, 6.95, .9], {}, "ghost"), aura = S.skin("ghost", k => k === "shell", "#a99bff", .34, 0), bulb = S.bulb(ghost, "#b9a8ff", 3, 3.5, [0, .6, .8]), veil = { p: { x: 9.75, y: 7.6, z: 1.3 }, u: { x: .3, y: 0, z: 0 }, v: { x: 0, y: .4, z: 0 }, c: [0, 0, 0], both: true };
  ghost.add(aura.m);
  S.lamps.push(veil);
  S.wave(ghost.children[0], (p, q, T) => {
    for (let j = 0; j < p.length; j += 3) {
      const w = Math.max(0, .62 - q[j + 1]) ** 2;
      p[j] = q[j] + Math.sin(T * 2.2 + q[j + 1] * 6) * .2 * w;
      p[j + 2] = q[j + 2] + Math.cos(T * 1.8 + q[j + 1] * 5 + q[j] * 3) * .16 * w;
    }
  });
  aura.m.geometry.setAttribute("position", ghost.children[0].geometry.attributes.position);
  let boo = 0;
  S.ticks.push((T, dt) => {
    boo = Math.max(0, boo - dt * .75);
    const k = Math.sin(boo * Math.PI), g = 1 + k * 1.2;
    ghost.position.set(9.75 + Math.sin(T * .55) * .3 - k * .5, 6.95 + Math.sin(T * .9) * .16 + k * .15, .9 + Math.sin(T * .4) * .15 + k * 1.1);
    ghost.rotation.set(k * .2, -.35 + Math.sin(T * .6) * .25 + (boo ? ease(1 - boo) * TAU : 0), Math.sin(T * .8) * .07);
    ghost.scale.setScalar(1.05 * (1 + k * .22));
    aura.u.uK.value = .3 + .06 * Math.sin(T * 1.7) + k * .4;
    veil.p.x = ghost.position.x - .1;
    veil.p.y = ghost.position.y + .55;
    veil.c = [2.6 * g, 2.3 * g, 4.4 * g];
    bulb.intensity = 3 * g;
  });
  S.hot("ghost", ghost, [0, .5, 0, .9, 1.05, .7], sfx => { if (boo) return; boo = 1; sfx("boo"); });

  const spider = S.live([-3.46, 5, 1.55], { s: .84 }, "spider"), thread = mesh(new THREE.CylinderGeometry(.0045, .0045, 1, 5).translate(0, .5, 0), lit({ color: "#d9d4e6", roughness: .6 }));
  S.all.add(thread);
  let low = 5, want = 5, calm = 4;
  S.ticks.push((T, dt) => {
    calm -= dt;
    if (calm < 0) { want = rnd(4.5, 5.6); calm = rnd(3, 7); }
    low += (want - low) * (1 - Math.exp(-dt * (want > 5.7 ? 7 : 1.1)));
    const a = Math.sin(T * 1.05) * .05;
    spider.position.set(-3.46 + Math.sin(a) * (6.02 - low), low + Math.abs(want - low) * .04 * Math.sin(T * 14), 1.55);
    spider.rotation.set(0, Math.sin(T * .7) * .5, a);
    thread.position.copy(spider.position);
    thread.scale.y = Math.max(.01, 6.02 - spider.position.y);
    thread.rotation.z = a;
  });
  S.hot("spider", spider, [0, -.03, 0, .55, .45, .35], sfx => { want = 5.82; calm = rnd(2.5, 4); sfx("page"); });
  const net = lit({ color: "#cfc8de", roughness: .6, side: THREE.DoubleSide });
  for (const [px, y, z, s, f] of [[-8.5, 6.04, 1.36, 1.05, 1], [8.5, 6.04, 1.36, .86, -1], [8.5, 3.26, 1.36, .95, -1], [-11.8, 9.4, -2.2, 1.7, 1]]) {
    const w = mesh(kit.geometry("web"), net, px, y, z);
    w.scale.set(s * f, s, s);
    S.all.add(w);
  }

  for (let i = 0; i < 5; i++) {
    const b = S.live([0, 8, 2], { s: rr(.95, 1.4) }, "bat"), wings = [-1, 1].map(s => { const w = S.live([0, 0, 0], { in: b }, "batwing"); w.children[0].scale.x = s; w.userData.s = s; return w; }), p = [rr(0, 50), rr(.8, 1.25), rr(6.9, 8.7), rr(1.9, 4.2)];
    S.ticks.push(T => {
      const t = T * .34 * p[1] + p[0], dx = Math.cos(t), f = Math.sin(T * 15 * p[1]);
      b.position.set(Math.sin(t) * 8.6 + Math.sin(t * 2.7) * 1.1, p[2] + Math.sin(t * 2.1) * .8 + Math.sin(T * 9 * p[1]) * .05, p[3] + Math.cos(t * 1.4) * 1.1);
      b.rotation.set(.15, dx * .8, -dx * .3);
      wings.forEach(w => { w.rotation.set(0, -w.userData.s * .25, w.userData.s * (f * .62 + .12)); });
    });
  }

  const fog = Array.from({ length: 11 }, (_, i) => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: S.dot, color: i % 3 ? "#8f7fb8" : "#7f9a7a", transparent: true, depthWrite: false, opacity: .1, toneMapped: false }));
    s.layers.set(1);
    s.scale.set(rr(4.4, 7.5), rr(.9, 1.5), 1);
    S.all.add(s);
    return [s, rr(-10, 10), rr(1.9, 6.4), rr(0, 20), rr(.12, .3)];
  });
  S.ticks.push(T => fog.forEach(([s, px, z, p, w]) => {
    const q = (px + T * w + 12) % 24 - 12;
    s.position.set(q, .22 + Math.sin(T * .4 + p) * .07, z);
    s.material.opacity = .17 * Math.min(1, (12 - Math.abs(q)) / 3) * (.8 + .2 * Math.sin(T * .6 + p));
  }));

  const half = [[0, .03], [.02, .075], [.035, .035], [.07, .05], [.12, .085], [.19, .06], [.17, 0], [.135, .02], [.1, -.035], [.065, -.005], [.03, -.055], [0, -.08]], bats = ROWS.flatMap(y => strand(y).filter((p, i) => i % 8 === 4 && open(p)));
  const paper = S.swarm(new THREE.ShapeGeometry(new THREE.Shape([...half, ...half.slice(1, -1).reverse().map(([a, b]) => [-a, b])].map(p => new THREE.Vector2(...p)))), lit({ color: "#8253cc", roughness: .8, side: THREE.DoubleSide }), bats.length, .8);
  S.all.add(paper);
  S.ticks.push(T => {
    bats.forEach((p, i) => { o.position.set(p[0], p[1] - .12, p[2] + .02); o.rotation.set(0, Math.sin(T * .9 + i * 1.3) * .5, Math.sin(T * 1.2 + i) * .06); o.scale.setScalar(1.15); o.updateMatrix(); paper.setMatrixAt(i, o.matrix); });
    paper.instanceMatrix.needsUpdate = true;
  });
  const t3 = tvTop(3);
  if (t3) {
    const cb = S.live([t3[0] - .78, t3[1], t3[2] + .38], { ry: .16, s: 1.14 }, "crystalball");
    const auraOrb = S.skin("crystalball", k => k === "panel", "#c95aff", .9, .55);
    cb.add(auraOrb.m);
    const cbLight = S.bulb(cb, "#b84dff", 3.6, 3.2, [0, .32, .2]);
    let surge = 0;
    S.ticks.push((T, dt) => {
      surge = Math.max(0, surge - dt * .8);
      const k = .85 + .2 * Math.sin(T * 2.4) + surge * 1.4;
      auraOrb.u.uK.value = k;
      cbLight.intensity = 3.4 * k;
    });
    S.hot("crystalball", cb, [0, .24, 0, .44, .52, .44], sfx => { surge = 1; sfx("boo"); });
  }
  const t9 = tvTop(9);
  if (t9) {
    const cd = S.live([t9[0] - .68, t9[1], t9[2] + .42], { ry: .2, s: 1.06 }, "candelabra");
    const fls = [[-.18, .515, 0], [0, .588, 0], [.18, .515, 0]].map(p => S.flame(cd, p, .13));
    const cdLight = S.bulb(cd, "#ff9838", 3.4, 3.6, [0, .58, .22]);
    S.ticks.push(() => { cdLight.intensity = 3.2 * fls[1].k * fls[1].flick; });
    S.hot("candelabra", cd, [0, .32, 0, .54, .7, .34], sfx => { const g = 1 - fls[0].goal; fls.forEach(f => { f.goal = g; }); sfx("lamp"); });
  }
  return { jack: "jack_c", s: 1.15, ry: -.1, h: .3, w: .28 };
}

function winter(S) {
  S.tree = tree(S);
  const nudgeSnow = S.sway("snowman", [4.32, TOP, .96], { ry: .18, s: 1.05 }, 1.3);
  S.hot("snowman", S.all, [4.32, TOP + .34, .96, .48, .72, .4], sfx => { nudgeSnow(); sfx("jingle"); });
  S.solid(0, { x: 4.32, y: 6.52, z: .96, kind: 1, hx: .18, color: [.85, .88, .95] });

  const sg = S.live([5.88, TOP, .98], { ry: -.08, s: 1.08 }, "snowglobe");
  const dome = mesh(new THREE.SphereGeometry(.138, 28, 20), new THREE.MeshPhysicalMaterial({ color: "#d8f0ff", emissive: "#28587a", emissiveIntensity: .35, roughness: .06, metalness: .05, transparent: true, opacity: .36, depthWrite: false }), 0, .235, 0);
  dome.layers.set(1);
  sg.add(dome);
  const N = 16, fInst = new THREE.InstancedMesh(new THREE.SphereGeometry(.006, 6, 6), new THREE.MeshBasicMaterial({ color: "#ffffff", toneMapped: false }), N), fo = new THREE.Object3D();
  fInst.layers.set(1);
  fInst.frustumCulled = false;
  sg.add(fInst);
  const flakes = Array.from({ length: N }, (_, i) => ({ a: i * 2.39996, r: .025 + (i % 5) * .018, ph: i * .61 }));
  let swirl = 0;
  S.ticks.push((T, dt) => {
    swirl = Math.max(0, swirl - dt * .45);
    const sp = .65 + swirl * 3.8;
    flakes.forEach((q, i) => {
      q.a += dt * sp;
      const y = .16 + ((q.ph - T * (.14 + swirl * .4)) % 1 + 1) % 1 * .165;
      const rad = q.r * Math.sin(Math.min(1, (y - .15) / .18) * Math.PI);
      fo.position.set(Math.cos(q.a) * rad, y, Math.sin(q.a) * rad);
      fo.updateMatrix();
      fInst.setMatrixAt(i, fo.matrix);
    });
    fInst.instanceMatrix.needsUpdate = true;
  });
  S.hot("snowglobe", sg, [0, .2, 0, .36, .42, .36], sfx => { swirl = 1.4; sfx("jingle"); });
  S.solid(0, { x: 5.88, y: 6.38, z: .98, kind: 1, hx: .16, color: [.5, .35, .25] });

  const nudgeNut = S.sway("nutcracker", [6.82, TOP, .96], { ry: -.22, s: 1.04 }, 1.2);
  S.hot("nutcracker", S.all, [6.82, TOP + .36, .96, .34, .74, .32], sfx => { nudgeNut(); sfx("drum"); });
  S.solid(0, { x: 6.82, y: 6.55, z: .96, kind: 1, hx: .12, color: [.65, .14, .16] });
}

const SETS = { spring, summer, autumn, halloween, winter };

export function dressSeason(ctx, scene, tvs) {
  keepClear([]);
  if (!ctx.kit.season) return null;
  const tvTop = id => { const v = tvs.find(t => t.tile === id); return v ? [v.g.position.x, v.g.position.y + v.H / 2 + .012, v.g.position.z] : null; };
  const S = stage(ctx, scene), q = SETS[ctx.season](S, tvTop), { seat, front } = S, perch = q && { x: 0, y: 0, z: 0, kind: 1, hx: Math.min(q.w, q.h / 2) * .9, color: [.35, .2, .14] };
  S.done();
  if (q?.jack) S.jack(q.jack, [0, 0, 0], { s: q.s, ry: q.ry, in: seat });
  else if (q) {
    const hop = S.sway(q.name, [0, 0, 0], { in: seat, s: q.s, ry: q.ry }, 1.6);
    S.hot(q.name, seat, [0, q.h / 2, 0, q.w * 2, q.h, q.w * 1.5], sfx => { hop(); sfx(q.snd); });
  }
  const season = {
    front, lights: S.lights, tree: S.tree,
    settle(list) {
      const v = list.find(t => t.tile === 2);
      seat.visible = !!(v && q);
      if (!seat.visible) return;
      const { x, y, z } = v.g.position, c = Math.cos(v.base), n = Math.sin(v.base);
      seat.position.set(x + c * .84 + n * .28, y + v.H / 2 + .012, z - n * .84 + c * .28);
      seat.rotation.y = v.base;
      Object.assign(perch, { x: seat.position.x, y: seat.position.y + q.h / 2, z: seat.position.z });
    },
    click(id, sfx) { S.things.get(id)(sfx); },
    get prims() { return [...S.solids[0], ...(front.visible ? S.solids[1] : []), ...(seat.visible ? [perch] : [])]; },
    get lamps() { return S.lamps.filter(l => !l.floor || front.visible); },
    tick(T, dt, air) { S.ticks.forEach(f => f(T, dt, air)); },
  };
  season.settle(tvs);
  return season;
}
