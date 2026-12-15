import * as THREE from "three";
import { castFile, clipFile } from "./night-cast.js";
import { dress } from "./night-wear.js";
import { person } from "./night-person.js";
import { SOFA, onSofa } from "./night-sofa.js";
import { canvas, tex } from "./night-kit.js";
import bin from "./miya.bin?url";
import gigaBin from "./miya-giga.bin?url";
import suit from "./miya-a.webp?url";
import suitN from "./miya-a-n.webp?url";
import suitM from "./miya-a-m.webp?url";
import coat from "./miya-b.webp?url";
import coatN from "./miya-b-n.webp?url";
import coatM from "./miya-b-m.webp?url";
import pin from "./miya-pin.webp?url";
import pinN from "./miya-pin-n.webp?url";
import pinM from "./miya-pin-m.webp?url";
import arm from "./miya-arm.webp?url";
import armN from "./miya-arm-n.webp?url";
import armM from "./miya-arm-m.webp?url";
import face from "./miya-face.webp?url";

export const miyabiFile = async season => dress(await castFile("miya", bin, { a: [suit, suitN, suitM], b: [coat, coatN, coatM], pin: [pin, pinN, pinM], arm: [arm, armN, armM], face: [face] }), season);
let gigaLoad = null;
export const gigaClip = () => (gigaLoad ||= clipFile(gigaBin).catch(e => { gigaLoad = null; throw e; }));

const STAND = [[-.1, .485, .16, .34, .62], [.112, .512, .16, .34, .62], [.388, .47, .13, .12, .8], [.384, .42, .1, .3, .42]];

function contact(parent, at, size) {
  const [c, x] = canvas(64, 64), g = x.createRadialGradient(32, 32, 2, 32, 32, 31), all = new THREE.Group();
  [[0, 1], [.35, .72], [.7, .22], [1, 0]].forEach(([k, v]) => g.addColorStop(k, `rgba(0,0,0,${v})`));
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  const map = tex(c), flat = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  STAND.forEach(([px, pz, w, d, k]) => {
    const m = new THREE.Mesh(flat, new THREE.MeshBasicMaterial({ map, transparent: true, opacity: k, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    m.position.set(px, .0335 / size, pz);
    m.scale.set(w, 1, d);
    all.add(m);
  });
  all.position.set(at.x, 0, at.z);
  all.rotation.y = SOFA.yaw;
  all.scale.setScalar(size);
  parent.add(all);
  const feet = ["DEF-Foot.L", "DEF-Foot.R"], rest = [], v = new THREE.Vector3();
  return {
    tick(a) {
      all.updateWorldMatrix(true, false);
      [1, 0].forEach((i, k) => {
        all.worldToLocal(a.bone(feet[k]).getWorldPosition(v));
        rest[k] ||= v.clone();
        const m = all.children[i];
        m.position.x = STAND[i][0] + v.x - rest[k].x;
        m.position.z = STAND[i][1] + v.z - rest[k].z;
        m.material.opacity = STAND[i][4] * Math.max(0, 1 - Math.max(0, v.y - rest[k].y - .02) * 7);
      });
    },
    dispose() { parent.remove(all); all.children.forEach(m => m.material.dispose()); flat.dispose(); map.dispose(); },
  };
}

const N = 26;
const TRAIL_VS = "attribute float aAge; attribute float aSide; varying float vAge,vSide; void main(){ vAge=aAge; vSide=aSide; gl_Position=projectionMatrix*viewMatrix*vec4(position,1.); }";
const TRAIL_FS = "varying float vAge,vSide; uniform float uPow; void main(){ float k=clamp(1.-vAge,0.,1.)*uPow, e=smoothstep(.1,1.,vSide), core=smoothstep(.9,1.,vSide); gl_FragColor=vec4(mix(vec3(.05,.42,1.1),vec3(1.1,1.9,2.2),core+e*e*.4)*k*k*(.12+e*.95),1.); }";

export function miyabi(ctx, parent) {
  const line = new THREE.BufferGeometry(), pos = new Float32Array(N * 6), age = new Float32Array(N * 2).fill(1), side = Float32Array.from({ length: N * 2 }, (_, i) => i % 2), idx = [];
  for (let i = 0; i < N - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2);
  line.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  line.setAttribute("aAge", new THREE.BufferAttribute(age, 1));
  line.setAttribute("aSide", new THREE.BufferAttribute(side, 1));
  line.setIndex(idx);
  const pow = { value: 0 }, trail = new THREE.Mesh(line, new THREE.ShaderMaterial({ uniforms: { uPow: pow }, vertexShader: TRAIL_VS, fragmentShader: TRAIL_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false }));
  trail.frustumCulled = false;
  trail.layers.set(1);
  trail.visible = false;
  parent.add(trail);
  const past = [], base = new THREE.Vector3(), tip = new THREE.Vector3();
  let hit = false;
  const spin = new THREE.Matrix4(), flip = new THREE.Matrix4();
  const at = onSofa(.36, .04), show = { i: -1, next: 0, seen: new THREE.Vector3(), tint: new THREE.Color(), glow: new THREE.Color() };
  const COAT = [.05, .12, .14], INK = [.02, .02, .03];
  const ground = contact(parent, at, 1.48);
  const me = person(parent, ctx.cast.miyabi, {
    kind: "miyabi", at: [at.x, 0, at.z], size: 1.48, yaw: SOFA.yaw, side: 1, neonMix: .3, low: -.375, lit: [.84, .98], neck: [.98, .5],
    look: { start: "idle", tone: [.5, .5, .7], ink: .002, line: [.02, .022, .035], cheek: [.36, .505, .64, .505], parts: { face: { face: true }, a: { relief: .95 }, b: { relief: 1.05, weave: 300 }, w: { relief: 1.05, weave: 260 }, pin: { relief: .9 }, arm: { relief: 1.1 } } },
    box: { size: [.34, 1.16, .44], at: [0, .62, .1] }, eyes: [0, 1.42, .05], gaze: [.085, .05], ears: ["DEF-Ear_01.L", "DEF-Ear_01.R"], heartsUp: -.36,
    loud: .92, film: true, drape: [["DEF-HairP_01", "DEF-HairP_02"], ["DEF-HairB_01.L", "DEF-HairB_02.L"], ["DEF-HairB_01.R", "DEF-HairB_02.R"]], hand: ["z", "x", -1, 3.2], bust: ["DEF-Chest.L", "DEF-Chest.R", 1.1], view: [0, 1.5, .14], shade: [[.42, 1.02], [.16, .66]], mouth: { a: "Mouth_Aa1_Unagi", o: "Mouth_Oo_Unagi", u: "Mouth_Uu_Unagi", i: "Mouth_Ii_Unagi", e: "Mouth_Ee_Unagi" },
    emo: { smile: [["Mouth_↖oo_Unagi", 1.28], ["Mouth_oo↗_Unagi", 1.24], ["Mouth_←oo_Unagi", .64], ["Mouth_oo→_Unagi", .62], ["COR - Mouth Edit", .95], ["Mouth_Laugh1_Unagi", .22]], happyEyes: [["EB_Relax_Unagi", .85]], browUp: [["EB_Relax_Unagi", .7]], browRelax: [["EB_Relax_Unagi", 1]], browWorry: [["EB_困扰_Unagi", 1]], browAngry: [["EB_Angry_Unagi", 1], ["Eye_Angry_Unagi", .85]], squint: [["Eye_Close_Unagi", .32]], surprise: [["Eye_Open_L_Unagi", .7], ["Eye_Open_R_Unagi", .7]] },
    balls: [["DEF-Head", [0, 1.46, 0], .15, INK], ["DEF-Spine04", [0, 1.17, .03], .15, COAT], ["COG", [0, .94, .02], .16, INK], ["DEF-Thigh02.L", [.02, .58, 0], .12, INK], ["DEF-Calf02.L", [.05, .26, 0], .07, INK], ["DEF-Calf02.R", [-.05, .26, 0], .07, INK], ["DEF-Scabbard", [.546, 1.865, .004], .03, INK], ["DEF-Scabbard", [.428, 1.894, .004], .028, INK]],
    coarse: [0, 1, 3], sleep: "", wake: "", happy: "", angry: "", shut: ["Eye_Close_Unagi", "EYE_Wink_L_Unagi", "EYE_Wink_R_Unagi"],
    plans: [], nightly: { clip: "yawn", first: [12, 25], every: [60, 130] },
    hug: { time: [.7, 4.9, 18.35, 19.6] }, meet: .5, fond: [1.8, 14], rate: { dance: 1.2 }, shots: { dance: [0, 1, 10.1, 11.02], giga: [0, .55, 162.4, 163.5] },
    free: { idle: 1, notice: [.95, 1.6], keen: .9, calm: 0, slash: .05, bow: .1, listen: .15, stretch: 0, shy: .15, pat: 0, hug: 0, dance: 0, giga: 0, hello: .8, love: .4, welcome: .3, yawn: 0 },
    eyesFree: { notice: [.85, 1], hug: 0, dance: 0, giga: 0, listen: .2, shy: .25, pat: 0, stretch: 0, love: .5, yawn: .3 },
    earsBy: {}, nervous: { hug: 1.8, calm: .4, shy: 2 },
    blush: { hug: 1, shy: 1, love: 1, giga: .22, pat: .25, hello: .15, welcome: .25 },
    sounds: {
      slash: [[.5, "cloth"], [2.1, "click"], [2.57, "shing"], [6, "sheath"], [8.8, "cloth"]], hug: [[5.5, "cloth"], [8.8, "cloth"], [11, "pulse"], [12.2, "pulse"], [13.4, "pulse"], [14.6, "pulse"], [17.8, "cloth"]],
      dance: [[.75, "cloth"], [9.3, "cloth"]], bow: [[.5, "cloth"]], pat: [[1.2, "cloth"]], listen: [[.3, "click"]], hello: [[.4, "cloth"]], love: [[.6, "cloth"], [2, "pulse"], [3, "pulse"]], welcome: [[.5, "cloth"]], stretch: [[.5, "cloth"], [1.5, "yawn"]], yawn: [[.9, "cloth"], [3.6, "cloth"]],
    },
    watch(one, T, dt, o) {
      const list = o.screens;
      if (!list.length) return null;
      if (o.pick >= 0) { show.i = o.pick; show.next = 3; }
      else if ((show.next -= dt) < 0 || show.i >= list.length) { show.next = 6 + Math.random() * 8; const order = list.map((s, i) => ({ i, k: (s.live ? 1 : .2) * (s.x > 0 ? 1 : .25) * Math.random() })).sort((x, y) => y.k - x.k); show.i = order[0].i; }
      const s = list[show.i];
      show.tint.lerp(s.tint, 1 - Math.exp(-dt * 4));
      return show.seen.set(s.x, s.y, s.z);
    },
    glow: (one, T, o) => show.glow.copy(show.tint).multiplyScalar((o.close ? 1.05 : .92) * (.76 + .18 * Math.sin(T * 7.3) * Math.sin(T * 3.1) + .14 * Math.sin(T * 17))),
    pet(one, part, way) {
      if (part !== "head") return false;
      one.state.joy = Math.min(1, one.state.joy + way);
      return true;
    },
    hair(a, x, z) {
      for (const n of ["L", "R"]) a.turn(`DEF-HairB_04.${n}`, 0, x * .12, z * .2);
      a.turn("DEF-HairP_04", 0, x * .12, z * .2);
      a.turn("DEF-Tie01", 0, 0, z * .3);
    },
    live(one, T, dt, o) {
      ground.tick(one.actor);
      if (Math.abs(one.state.turn) > .001) {
        const p = one.root.position;
        spin.makeTranslation(p.x, p.y, p.z).multiply(flip.makeRotationY(-one.state.turn)).multiply(flip.makeTranslation(-p.x, -p.y, -p.z));
        for (const n of ["DEF-Katana", "DEF-Scabbard"]) {
          const b = one.actor.bone(n);
          b.updateWorldMatrix(true, false);
          flip.copy(b.parent.matrixWorld).invert().multiply(spin).multiply(b.matrixWorld).decompose(b.position, b.quaternion, b.scale);
        }
      }
      const a = one.actor, cut = a.name === "slash" && a.time > 2.51 && a.time < 3.05, b = a.bone("DEF-Katana"), inv = a.file.inverse[a.by["DEF-Katana"]];
      if (a.name === "love" && one.state.talkMix < .2) {
        a.extra.Mouth_Laugh1_Unagi = Math.max(a.extra.Mouth_Laugh1_Unagi || 0, .42);
        a.extra.EB_Relax_Unagi = Math.max(a.extra.EB_Relax_Unagi || 0, .85);
      } else if (a.name === "shy") {
        a.extra.EB_困扰_Unagi = Math.max(a.extra.EB_困扰_Unagi || 0, .35);
        a.extra.Mouth_Laugh1_Unagi = Math.max(a.extra.Mouth_Laugh1_Unagi || 0, .24);
      } else if ((a.name === "hello" || a.name === "welcome") && one.state.talkMix < .2) {
        a.extra.Mouth_Laugh1_Unagi = Math.max(a.extra.Mouth_Laugh1_Unagi || 0, .32);
      }
      if (a.name === "slash" && a.time > 2.63 && !hit) { hit = true; o.strike(); }
      if (a.name !== "slash" || a.time < 2.4) hit = false;
      past.forEach(p => { p.t += dt * 3.4; });
      while (past.length && past[past.length - 1].t > 1) past.pop();
      if (cut) {
        b.updateWorldMatrix(true, false);
        base.set(-.2, 1.94, 0).applyMatrix4(inv).applyMatrix4(b.matrixWorld);
        tip.set(.56, 1.865, 0).applyMatrix4(inv).applyMatrix4(b.matrixWorld);
        past.unshift({ a: base.clone(), b: tip.clone(), t: 0 });
        if (past.length > N) past.pop();
      }
      trail.visible = past.length > 1;
      if (!trail.visible) return;
      pow.value = 1;
      for (let i = 0; i < N; i++) {
        const p = past[Math.min(i, past.length - 1)];
        p.a.toArray(pos, i * 6);
        p.b.toArray(pos, i * 6 + 3);
        age[i * 2] = age[i * 2 + 1] = i < past.length ? p.t : 1;
      }
      line.attributes.position.needsUpdate = line.attributes.aAge.needsUpdate = true;
    },
    dispose() { line.dispose(); trail.material.dispose(); ground.dispose(); },
  });
  me.zone("DEF-Head", "head", new THREE.SphereGeometry(.15, 14, 10), 0, .09, 0);
  me.zone("DEF-Katana", "blade", new THREE.CylinderGeometry(.045, .045, .5, 8), 0, .02, 0);
  const spirit = file => file.bones.findIndex(([n]) => /Tailless/.test(n));
  const s = spirit(me.actor.file);
  if (s >= 0) me.zone(me.actor.file.bones[s][0], "spirit", new THREE.SphereGeometry(.12, 12, 8), 0, .09, 0);
  me.zone(null, "body", new THREE.BoxGeometry(.3, .9, .26), 0, .8, 0);
  return me;
}
