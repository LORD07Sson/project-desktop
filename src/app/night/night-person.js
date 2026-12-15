import * as THREE from "three";
import { Actor, Bust, Ears, Gaze, Hands, Spring, hearts } from "./night-cast.js";
import { heart } from "./night-cat.js";
import { LINES, speaker } from "./night-voice.js";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ramp = (t, a, b) => { const k = clamp((t - a) / (b - a), 0, 1); return k * k * (3 - 2 * k); };
const met = new Set();
const wait = ([a, b]) => a + Math.random() * (b - a);
const FILMED = ["hug", "notice", "dance", "giga"];

export function person(parent, file, p) {
  const a = new Actor(file, p.look), { root, u } = a, hits = [], ghost = new THREE.MeshBasicMaterial({ visible: false }), puff = heart();
  const spot = { x: p.at[0], y: p.at[1], z: p.at[2], yaw: p.yaw };
  root.scale.setScalar(p.size);
  parent.add(root);
  const zone = (bone, id, geo, x = 0, y = 0, z = 0) => {
    const h = new THREE.Mesh(geo, ghost), to = bone ? a.bone(bone) : root;
    h.position.set(x, y, z);
    h.userData.part = { id };
    h.layers.set(1);
    to.add(h);
    hits.push(h);
    return h;
  };
  const box = new THREE.Mesh(new THREE.BoxGeometry(...p.box.size), ghost);
  box.position.set(...p.box.at);
  box.userData.pick = { kind: p.kind };
  box.layers.set(1);
  root.add(box);
  const front = new THREE.Object3D(), headAt = a.by["DEF-Head"], toHead = file.inverse[headAt];
  front.position.set(...p.eyes).applyMatrix4(toHead);
  front.quaternion.setFromRotationMatrix(toHead);
  a.bones[headAt].add(front);
  const balls = p.balls.map(([bone, at, r, color]) => ({ bone: a.bone(bone), at: new THREE.Vector3(...at).applyMatrix4(file.inverse[a.by[bone]]), prim: { x: 0, y: 0, z: 0, kind: 1, hx: r * p.size, color } }));
  const ears = new Ears(a, ...p.ears), gaze = new Gaze(a, "DEF-Eye.L", "DEF-Eye.R", p.gaze), hands = p.hand ? new Hands(a, p.hand) : null, bust = p.bust ? new Bust(a, p.bust) : null, love = hearts(root, puff), lean = new Spring(70, 11), swingX = new Spring(60, 5.5), swingZ = new Spring(52, 5), voice = speaker(p.kind, () => p.volume?.() ?? 1);
  const eye = new THREE.Vector3(), aim = new THREE.Vector3(), target = new THREE.Vector3(), point = new THREE.Vector3(), seen = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(), back = new THREE.Vector3(), tone = new THREE.Color(), mid = new THREE.Vector3(), headPos = new THREE.Vector3();
  const S = { joy: 0, upset: 0, held: null, asleep: false, next: 4, hugAt: 0, heard: -1, yaw: 0, pitch: 0, free: 1, was: false, blink: 2, blinkT: -1, last: null, blush: 0, near: 0, turn: 0, hi: 0, base: "idle", face: 1, faceAt: 0, lift: 0, head: null, frame: 3, seen: null, nightAt: null, pick: -1, spark: 0, talkMix: 0, fond: 0, meet: 0, film: 0, emo: { smile: 0, happyEyes: 0, browUp: 0, browRelax: 0, browWorry: 0, browAngry: 0, squint: 0, surprise: 0 } };
  const go = (name, fade = .3) => { a.play(name, fade, { rate: p.rate?.[name] }); S.heard = -1; };
  const is = name => a.name === name;
  const atBase = () => a.name === S.base, filmed = () => !!p.film && FILMED.includes(a.name), shot = [], share = (v, t) => Array.isArray(v) ? ramp(t, v[0], v[1]) : v;

  const me = {
    actor: a, root, hits, zone, go, state: S, u, front, prims: balls.map(b => b.prim), coarse: p.coarse.map(i => balls[i].prim), spot, voice,
    get at() { return target.set(...p.view).applyAxisAngle(THREE.Object3D.DEFAULT_UP, spot.yaw).add(root.position).clone(); },
    get lift() { return S.lift; },
    get mood() { return S.asleep ? p.sleep : S.upset > .4 && p.angry ? p.angry : S.joy > .15 && p.happy ? "joy" : a.name; },
    get joy() { return S.joy; },
    get busy() { return !a.file.clips[a.name].loop; },
    get line() { return voice.line; },
    get said() { return voice.talking || voice.line ? S.line : ""; },
    get near() { return S.near; },
    can: name => !!a.file.clips[name],
    say(id) {
      const line = LINES[id];
      S.asleep = false;
      S.line = id;
      voice.say(id);
      go(line.clip);
      p.onSay?.(id);
    },
    act(name) {
      S.asleep = false;
      S.next = 3 + Math.random() * 4;
      if (LINES[name]) { me.say(name); return; }
      voice.stop();
      if (name === "hug") S.hugAt = Infinity;
      go(p.swap?.(name, me) || name);
    },
    touch(h) { S.held = h; S.face = 1; S.faceAt = 0; },
    release() { S.held = null; },
    pet(h, way) {
      S.held = h;
      const part = h.object.userData.part.id;
      if (p.pet?.(me, part, way)) return;
      S.upset = Math.max(0, S.upset - way * 3);
      S.joy = Math.min(1, S.joy + way * (part === "head" ? 1.1 : .35));
    },
    close() {
      const own = a.shot(shot);
      if (own) { eye.fromArray(own, 0); aim.fromArray(own, 3); }
      else if (p.hug.eye) {
        eye.set(...p.hug.eye);
        aim.set(...p.hug.look);
        if (S.base !== "idle") { eye.y += .1; aim.y += .1; }
      } else return null;
      root.updateWorldMatrix(true, false);
      return { k: S.near, eye: root.localToWorld(eye), look: root.localToWorld(aim), roll: own ? own[6] : 0, soft: own ? own[8] * S.near : 0, wide: own ? own[9] || 1 : 0 };
    },
    tick(T, dt, o) {
      const k = r => 1 - Math.exp(-dt * r), once = me.busy, t = a.time, hugging = a.name === "hug" || a.name === "ridehug", mouth = voice.tick(dt);
      if (o.close !== S.was) {
        S.was = o.close;
        S.hugAt = T + 9 + Math.random() * 4;
        S.next = Math.min(S.next, 4);
        S.hi = o.close && o.greet && !o.still ? T + .7 : 0;
        S.meet = o.close && p.meet && !o.still && !o.calm ? T + p.meet : 0;
        S.fond = 0;
        if (!o.close) { voice.stop(); S.held = null; if (filmed()) go(S.base, .6); }
      }
      if (p.fond) S.fond = S.held && S.joy > .5 && is("idle") ? S.fond + dt : S.fond > 0 ? Math.max(0, S.fond - dt * .5) : S.fond;
      S.joy = Math.max(0, S.joy - dt * (S.held ? .05 : .2));
      S.upset = Math.max(0, S.upset - dt * .35);
      if (S.hi && T > S.hi && !once) { S.hi = 0; const first = !met.has(p.kind); met.add(p.kind); if (first || Math.random() > .4) me.say(first ? "welcome" : o.part === "utro" ? "morning" : o.part === "noch" && Math.random() > .5 ? "night" : "hello"); }
      else if (S.meet && T > S.meet && is("idle")) { S.meet = 0; if (S.joy < .2) { S.face = 1; S.faceAt = 7; go("notice", .5); } }
      else if (p.fond && o.close && !o.still && is("idle") && S.fond > p.fond[0]) { S.fond = -p.fond[1]; S.meet = 0; go("hug", .5); }
      else if (p.sleep && o.sleepy && !S.asleep && !o.close && is("idle")) { S.asleep = true; go(p.sleep, 1.6); }
      else if (S.asleep && !o.sleepy) { S.asleep = false; S.next = 5; if (p.wake) go(p.wake, .5); else go(S.base, .5); }
      else if (p.happy && S.joy > .2 && S.base === "idle" && !is(p.happy) && !is(p.angry) && !hugging && !voice.talking) go(p.happy, .4);
      else if (p.happy && is(p.happy) && S.joy < .05 && !once) { S.next = 2 + Math.random() * 3; go(S.base, .5); }
      else if (once && a.left < (filmed() ? .12 : .3)) { S.next = (o.close ? 2 : 5) + Math.random() * (o.close ? 3 : 8); if (hugging) S.hugAt = T + 38 + Math.random() * 30; go(me.after?.(a.name) || S.base, filmed() ? .9 : .35); }
      else if (p.nightly && o.part === "noch" && is("idle") && S.base === "idle" && !o.still && !S.held && S.joy < .2 && !voice.talking && T > (S.nightAt ??= T + wait(p.nightly.first))) { S.nightAt = T + wait(p.nightly.every); go(p.nightly.clip, .45); }
      else if (p.plans.length && is("idle") && S.base === "idle" && !o.still && o.close && T > S.hugAt) { S.hugAt = Infinity; go("hug", .4); }
      else if (p.plans.length && is("idle") && S.base === "idle" && !o.still && (S.next -= dt) < 0) {
        const plans = p.plans.filter(x => o.close || !x[2]);
        if (plans.length) {
          let r = Math.random() * plans.reduce((s, x) => s + x[1], 0);
          const pick = (plans.find(x => (r -= x[1]) < 0) || plans[0])[0];
          if (LINES[pick]) me.say(pick);
          else go(pick);
        }
      }
      const cut = hugging ? p.hug.time : p.shots?.[a.name], [i0, i1, o0, o1] = cut || [];
      S.near = cut && o.close ? Math.min(ramp(t, i0, i1), 1 - ramp(t, o0, o1)) : Math.max(0, S.near - dt * 1.6);
      const want = hugging && p.hug.turn && o.close ? p.hug.turn * Math.min(ramp(t, p.hug.spin[0], p.hug.spin[1]), 1 - ramp(t, p.hug.spin[2], p.hug.spin[3])) : 0;
      S.turn = hugging ? want : S.turn * (1 - k(4));
      root.position.set(spot.x, spot.y, spot.z);
      root.rotation.y = spot.yaw + S.turn;
      const list = p.sounds[a.name];
      if (o.close && list) list.forEach(([at, name], i) => { if (i > S.heard && t >= at && t < at + .3) { S.heard = i; o.sfx(name); } });

      o.cam.matrixWorld.extractBasis(right, up, back);
      const viewer = seen.copy(o.cam.position).addScaledVector(right, o.mx * 1.1).addScaledVector(up, -o.my * .7), tv = p.watch?.(me, T, dt, o);
      if (tv && !S.held && !voice.talking) {
        if ((S.faceAt -= dt) < 0) { S.face = o.close ? (S.face ? 0 : Math.random() > .25 ? 1 : 0) : o.over ? 1 : 0; S.faceAt = (S.face ? 3 : 4.5) + Math.random() * 4; }
        if (o.over) { S.face = 1; S.faceAt = .6; }
      } else { S.face = 1; S.faceAt = voice.talking ? 1.5 : S.faceAt; }
      if (o.look) target.copy(o.look);
      else if (tv && !S.face) target.copy(tv);
      else if (o.close || o.over) target.copy(viewer);
      else target.set(o.cam.position.x + o.mx * 16, o.cam.position.y - o.my * 8, 8);
      point.copy(target);
      root.updateWorldMatrix(true, false);
      root.worldToLocal(point).sub(eye.set(...p.eyes).setY(p.eyes[1] + (p.low || 0)));
      S.free += ((share(p.free[a.name], t) ?? .5) - S.free) * k(5);
      S.film += ((filmed() ? 1 : 0) - S.film) * k(6);
      const alive = 1 - S.film;
      const gy = clamp(Math.atan2(point.x, point.z) * .78, -p.neck[0], p.neck[0]) * S.free, gp = clamp(-Math.atan2(point.y, Math.hypot(point.x, point.z)) * .6, -p.neck[1], p.neck[1]) * S.free;
      S.yaw += (gy - S.yaw) * k(4.2);
      S.pitch += (gp - S.pitch) * k(4.2);
      if (Math.abs(gy - S.yaw) > .34 && S.blinkT < 0 && S.blink > .35) S.blink = .05;
      if (o.pick !== S.pick) { S.pick = o.pick; if (o.pick >= 0) S.spark = 1; }
      S.spark = Math.max(0, S.spark - dt * 1.4);
      if (S.held) point.copy(S.held.point).project(o.cam);
      const head = front.getWorldPosition(headPos).project(o.cam);
      lean.to = filmed() ? 0 : S.held?.object.userData.part.id === "head" ? clamp((point.x - head.x) * -1.6, -.2, .2) : 0;
      const beat = Math.max(0, o.beat - .3) * (atBase() ? .1 : 0), tilt = lean.tick(dt);
      const torchAim = o.dark > .3 ? Math.max(0, u.uTorchD.value.dot(point.copy(u.uHead.value).sub(u.uTorchP.value).normalize())) : 0;
      const glare = o.dark > .3 ? ramp(torchAim, .93, .985) * o.dark : 0;
      a.tick(dt, () => {
        const br = Math.sin(T * 1.72 + p.size) * .65 + Math.sin(T * .63 + p.size * 2) * .35;
        const sway = Math.sin(T * .47 + p.size) * .009;
        if (atBase() && !o.still && !p.film) {
          a.turn("DEF-Spine03", br * .011, sway * .6, sway);
          a.turn("DEF-Spine04", br * .014, 0, sway * .5);
          a.turn("DEF-Shoulder.L", 0, 0, br * .012);
          a.turn("DEF-Shoulder.R", 0, 0, -br * .012);
        }
        let mouthPeak = 0;
        for (const v in mouth) { const mv = mouth[v] * p.loud; if (mv > mouthPeak) mouthPeak = mv; }
        const talkNod = mouthPeak * .055 * Math.sin(T * 7.5 + p.size);
        const talkTilt = mouthPeak * .035 * Math.cos(T * 4.2);
        if (p.drape) a.hold(p.drape);
        a.turn("DEF-Neck", S.pitch * .35 + (beat - br * .008) * alive + talkNod * .4, S.yaw * .38, tilt * .4 + talkTilt * .4);
        a.turn("DEF-Head", S.pitch * .65 + (beat - br * .006) * alive + talkNod * .6, S.yaw * .62, tilt * .6 + talkTilt * .6);
        if (p.drape) a.pin();
        front.updateWorldMatrix(true, false);
        const e = front.matrixWorld.elements, scale = Math.hypot(e[0], e[1], e[2]) || p.size, hx = Math.atan2(e[8], e[10]) - root.rotation.y, hz = Math.asin(clamp(e[1] / scale, -1, 1));
        if (!S.last) S.last = [hx, hz];
        const dx = Math.atan2(Math.sin(hx - S.last[0]), Math.cos(hx - S.last[0])), vx = clamp(dx / Math.max(dt, .004), -5, 5), vz = clamp((hz - S.last[1]) / Math.max(dt, .004), -5, 5);
        S.last = [hx, hz];
        swingX.to = -vx * .1;
        swingZ.to = -hz * .5 - vz * .05 - vx * .04;
        p.hair(a, swingX.tick(dt) * alive, swingZ.tick(dt) * alive, T);
        const handFree = !o.still && ["idle", "calm", "ride", "joy"].includes(a.name);
        hands?.tick(dt, T, { active: handFree, br, joy: S.joy, upset: S.upset, over: o.over, beat: o.beat, talk: S.talkMix });
        if (!o.still) bust?.tick(dt, br);
        if (p.jaw && mouthPeak > .01) a.local("DEF-Jaw", mouthPeak * p.jaw, 0, 0);
        const shut = p.shut.reduce((s, n) => s + (a.face[n] || 0), 0);
        front.worldToLocal(target);
        const vis = ramp(target.z, -.2, .25), gz = Math.max(target.z, .15);
        gaze.tick(dt, Math.atan2(target.x, gz) / .5 * vis, -Math.atan2(target.y, Math.hypot(target.x, gz)) / .4 * vis, shut > .5 || S.asleep ? 0 : share(p.eyesFree?.[a.name], t) ?? 1, o.close || o.over);
        for (const key in a.extra) a.extra[key] = 0;
        if (S.blinkT >= 0) {
          S.blinkT += dt;
          if (S.blinkT >= .185) { S.blinkT = -1; S.blink = Math.random() < .22 ? .18 + Math.random() * .12 : 2.1 + Math.random() * 3.4; }
        } else if ((S.blink -= dt) <= 0) {
          S.blinkT = 0;
        }
        const blinkV = S.blinkT < 0 || shut > .15 || S.asleep || filmed() ? 0 : S.blinkT < .055 ? ramp(S.blinkT, 0, .055) : S.blinkT < .08 ? 1 : 1 - ramp(S.blinkT, .08, .185);
        a.extra[p.shut[0]] = blinkV;
        for (const v in mouth) a.extra[p.mouth[v]] = mouth[v] * p.loud;
        S.talkMix += ((voice.talking || mouthPeak > .03 ? 1 : 0) - S.talkMix) * k(14);
        a.mouthSuppress = S.talkMix;
        const busyFace = S.asleep || filmed() || ["hiss", "slash", "yawn", "blep", "mlem", "wash", "hug", "ridehug"].includes(a.name);
        const lookDown = clamp(gaze.y * .45, 0, .32), lookUp = clamp(-gaze.y * .45, 0, .28);
        const warm = busyFace ? 0 : Math.min(1, S.joy * .95 + (o.over ? .32 : 0) + (o.close ? .22 : 0) + Math.max(0, o.beat - .35) * .35);
        const microSmile = !busyFace && !o.still ? (.05 + .04 * Math.sin(T * .62 + p.size)) : 0;
        const goals = {
          smile: busyFace || S.talkMix > .15 ? 0 : clamp(microSmile + S.joy * .72 + (o.over ? .24 : 0) + (o.close ? .18 : 0) + Math.max(0, o.beat - .35) * .2, 0, .78),
          happyEyes: busyFace ? 0 : clamp(warm * .75, 0, .78),
          browUp: busyFace ? 0 : clamp((o.over ? .28 : 0) + S.spark * .38 + (voice.talking ? .18 + mouthPeak * .24 : 0) + lookUp, 0, .6),
          browRelax: busyFace ? 0 : clamp(S.joy * .75 + (o.close ? .22 : 0), 0, .8),
          browWorry: clamp(glare * .75 + (S.upset > .15 ? S.upset * .35 : 0), 0, .8) * alive,
          browAngry: clamp(S.upset * .9, 0, .9),
          squint: alive * clamp(glare * .65 + (o.sleepy && !S.asleep ? .28 : 0) + (S.joy > .25 && !busyFace ? (S.joy - .25) * .35 : 0) + (!busyFace && shut < .15 ? lookDown : 0), 0, .7),
          surprise: busyFace ? 0 : clamp(S.spark * .35, 0, .4),
        };
        const ek = k(8);
        for (const name in S.emo) {
          S.emo[name] += (goals[name] - S.emo[name]) * ek;
          const map = p.emo?.[name];
          if (!map || S.emo[name] < .005) continue;
          for (const [mk, scale] of map) a.extra[mk] = Math.max(a.extra[mk] || 0, S.emo[name] * scale);
        }
        const [out, tip] = p.earsBy[me.mood] || [0, 0];
        ears.tick(dt, T, { out: (out + beat * 1.2 + S.joy * .14 - S.upset * .22) * alive, tip: (tip + S.upset * .15) * alive, side: clamp(S.yaw * 1.5, -1, 1) * alive, nervous: filmed() ? 0 : (p.nervous[me.mood] || 1) + (o.over ? .6 : 0) + S.spark + (voice.talking ? .5 : 0) });
        p.live?.(me, T, dt, o);
      });
      a.swing(dt, is("idle") && a.layers.length < 2);
      balls.forEach(b => { b.bone.updateWorldMatrix(true, false); point.copy(b.at).applyMatrix4(b.bone.matrixWorld); b.prim.x = point.x; b.prim.y = point.y; b.prim.z = point.z; });
      u.uHead.value.set(balls[0].prim.x, balls[0].prim.y, balls[0].prim.z);
      if (is("idle")) S.head ??= balls[0].prim.y;
      S.lift += ((S.head === null ? 0 : clamp(balls[0].prim.y - S.head, 0, 1.4)) - S.lift) * k(6);
      const pose = (hugging || cut) && a.shot(shot);
      S.blush += ((pose ? pose[7] : Math.max(p.blush[me.mood] || 0, S.joy * .9, o.over ? .16 : 0)) - S.blush) * k(2.5);
      u.uBlush.value = S.blush;
      love.tick(T, dt, o.close && (filmed() ? false : hugging ? S.near > .9 : is("love") ? t > 1.6 && a.left > 1 : S.joy > .45), () => { const s = Math.random() > .5 ? 1 : -1; return hugging ? { x: p.hug.eye[0] + s * (.1 + Math.random() * .1), y: p.hug.eye[1] - .08 + (S.base === "idle" ? 0 : .1), z: p.hug.eye[2] - .3 } : { x: s * (.14 + Math.random() * .06), y: p.eyes[1] + p.heartsUp, z: .1 }; });

      const far = 1 - o.dark * .95;
      u.uKey.value.copy(right).multiplyScalar(-.5 * p.side).addScaledVector(up, .62).addScaledVector(back, .7).normalize();
      tone.setRGB(...o.sun);
      const peak = Math.max(tone.r, tone.g, tone.b, .01);
      u.uLit.value.setRGB(1, 1, 1).lerp(tone.multiplyScalar(1 / peak), .16).multiplyScalar((o.close ? p.lit[1] : p.lit[0]) * far);
      const [cool, warm] = o.neon;
      tone.setRGB(...cool).lerp(u.uFill.value.setRGB(...warm), p.neonMix).multiplyScalar(.72 * o.power * far);
      const glow = p.glow?.(me, T, o);
      u.uGlowR.value.setRGB(.46, .34, .68).multiplyScalar(.5 * far);
      u.uGlowL.value.copy(tone);
      u.uFill.value.copy(tone).multiplyScalar(.22);
      if (glow) { u.uGlowR.value.lerp(glow, .85 * far); u.uFill.value.r += glow.r * .22 * far; u.uFill.value.g += glow.g * .22 * far; u.uFill.value.b += glow.b * .22 * far; }
      u.uDim.value = far;
      u.uTorchP.value.copy(o.torch.position);
      u.uTorchD.value.copy(o.torch.target.position).sub(o.torch.position).normalize();
      u.uTorchC.value.setRGB(1, .92, .78).multiplyScalar(o.dark * .95);
      u.uSize.value = p.size;
      const wide = p.shade[o.close && !p.shots?.[a.name] ? 1 : 0];
      a.bone("DEF-Head").getWorldPosition(mid);
      mid.y -= wide[0] * p.size;
      S.frame = (S.frame + 1) % 4;
      if (o.close || !S.frame || S.was !== S.seen) { S.seen = S.was; a.shadow(o.renderer, wide[1] * p.size, mid); }
    },
    dispose() { voice.stop(); a.dispose(); puff.dispose(); ghost.dispose(); p.dispose?.(); },
  };
  return me;
}
