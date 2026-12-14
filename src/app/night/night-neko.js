import * as THREE from "three";
import { castFile } from "./night-cast.js";
import { person } from "./night-person.js";
import bin from "./neko.bin?url";
import body from "./neko-body.webp?url";
import bodyN from "./neko-body-n.webp?url";
import bodyM from "./neko-body-m.webp?url";
import hair from "./neko-hair.webp?url";
import hairN from "./neko-hair-n.webp?url";
import hairM from "./neko-hair-m.webp?url";
import face from "./neko-face.webp?url";

export const nekoFile = () => castFile("neko", bin, { body: [body, bodyN, bodyM], hair: [hair, hairN, hairM], face: [face] });

const HOME = { x: 7.05, y: 6.2, z: .92, yaw: -.22 };
const PERCH = { x: .55, z: 3.5 };
const SKIN = [.2, .06, .05];
const DARK = [.04, .04, .05];
const WAG = { idle: [.1, 1.7], joy: [.2, 4.2], hug: [.24, 5.2], ridehug: [.24, 5.2], ride: [.2, 3.6], hiss: [.3, 10], nap: [.03, .7], peek: [.18, 3.4], nya: [.22, 5], hello: [.24, 5], love: [.2, 4], welcome: [.16, 3], blep: [.16, 3], mlem: [.12, 2.4], wash: [.1, 1.5], stroke: [.14, 2.4], yawn: [.06, 1.2] };
const soft = (t, a, b) => { const k = Math.max(0, Math.min(1, (t - a) / (b - a))); return k * k * (3 - 2 * k); };

export function neko(ctx, parent, cat, vac) {
  const wag = { a: .1, s: 1.7, p: 0, flick: 0, next: 3 }, trip = { on: "", at: 0, t: 0, next: 60 + Math.random() * 60, hug: false };
  const purr = [2.6, 3.6, 4.6, 5.6].map(t => [t, "purr"]);
  const me = person(parent, ctx.cast.neko, {
    kind: "neko", at: [HOME.x, HOME.y, HOME.z], size: 1.94, yaw: HOME.yaw, side: 1, neonMix: .58, low: -.652, lit: [.82, .96], neck: [.95, .42],
    look: { start: "idle", tone: [.56, .47, .66], ink: .0021, line: [.045, .022, .04], cheek: [.36, .505, .64, .505], parts: { face: { face: true }, body: { relief: 1.15, weave: 330 }, hair: { relief: .8 } } },
    box: { size: [.42, 1.02, .5], at: [0, .24, .1] }, eyes: [0, 1.17, .05], gaze: [.085, .05], ears: ["DEF-Ear.L", "DEF-Ear.R"], heartsUp: -.66,
    loud: .88, hand: ["x", "x", -1, .75], bust: ["DEF-Breast.L", "DEF-Breast.R", .9], jaw: .09, label: [0, 0, 0], view: [.05, .9, .11], shade: [[.36, .86], [.1, .6]], mouth: { a: "Mouth_Aa1", o: "Mouth_Oo1", u: "Mouth_Uu3", i: "Mouth_Ii2", e: "Mouth_Ee3" },
    emo: { smile: [["Mouth_Laugh", .85]], happyEyes: [["Eye_下眼睑↑", .9], ["Eye_Relax", .55]], browUp: [["EB_L↑", .85], ["EB_R↑", .85]], browRelax: [["EB_Relax", 1]], browWorry: [["EB_困扰", 1]], browAngry: [["EB_Angry", 1], ["EB_皱", .85], ["Eye_Angry", .85]], squint: [["Eye_半闭", .85]], surprise: [["Eye_Open_L", .75], ["Eye_Open_R", .75]] },
    balls: [["DEF-Head", [0, 1.2, 0], .155, DARK], ["DEF-Spine04", [0, .93, .01], .125, SKIN], ["DEF-Spine01", [0, .74, 0], .12, SKIN], ["DEF-Thigh02.L", [.02, .5, 0], .095, DARK], ["DEF-Calf01.L", [.06, .26, 0], .07, SKIN], ["DEF-Calf01.R", [-.06, .26, 0], .07, SKIN]],
    coarse: [0, 1], sleep: "nap", wake: "yawn", happy: "joy", angry: "hiss", shut: ["Eye_Close", "EYE_Wink_L", "EYE_Wink_R"],
    plans: [["wash", 4], ["stroke", 2], ["mlem", 2], ["blep", 1.6], ["yawn", 1], ["nya", .8], ["peek", 2, true], ["love", .7, true]],
    hug: { eye: [0, .535, .69], look: [0, .515, .2], time: [1.1, 2.1, 6.7, 7.7] },
    free: { idle: 1, ride: .8, joy: .3, blep: .35, nya: .5, hiss: .7, wash: .12, stroke: 0, nap: 0, yawn: 0, mlem: .4, hug: .05, ridehug: .05, peek: .3, hello: .7, love: .35, welcome: .25, leap: .2, leapup: 0 },
    eyesFree: { stroke: 0, mlem: .3, love: .4 },
    earsBy: { joy: [.12, 0], nap: [.1, 0] }, nervous: { joy: 2.2, hug: 2.4, ridehug: 2.4, nap: .5, hiss: .2, peek: 1.6 },
    blush: { hug: 1, ridehug: 1, love: 1, joy: .8, blep: .35, nya: .5, hello: .3, welcome: .4 },
    sounds: {
      wash: [1.1, 1.82, 2.54, 3.26, 6.7, 7.42, 8.14].map(t => [t, "lick"]), mlem: [[.6, "lick"]], blep: [[.5, "jingle"]], yawn: [[.9, "yawn"]], nya: [[.55, "nya"], [1.2, "jingle"]],
      hiss: [[.25, "snarl"]], stroke: [[1, "jingle"]], peek: [[.5, "jingle"], [2.5, "nya"]], hug: [[.4, "nya"], [1.7, "jingle"], ...purr, [7.2, "jingle"]], ridehug: [[.4, "nya"], [1.7, "jingle"], ...purr, [7.2, "jingle"]],
      hello: [[.35, "jingle"]], welcome: [[1, "jingle"], [3, "jingle"]], love: [[1, "jingle"]], leap: [[.3, "whoosh"], [1.02, "step"]], leapup: [[.1, "whoosh"], [.9, "jingle"]],
    },
    swap: name => me.state.base === "ride" ? (name === "hug" ? "ridehug" : ["wash", "stroke", "yawn", "peek", "nap"].includes(name) ? "ride" : name) : name,
    pet(one, part, way) {
      if (part !== "tail" || one.state.base !== "idle") return false;
      one.state.upset = Math.min(1, one.state.upset + way * 2.4);
      if (one.state.upset > .4 && one.actor.name !== "hiss") one.go("hiss", .15);
      return true;
    },
    hair(a, x, z, T) {
      const sway = Math.sin(T * 1.35) * .018;
      a.turn("DEF-Ponytail01", -.04 - Math.abs(x) * .2, x * .45, z * .65 + sway);
      a.turn("DEF-Ponytail02", 0, x * .35, z * .8 + sway * 1.2);
      a.turn("DEF-Ponytail03", 0, x * .4, z * 1.05 - sway);
      a.turn("DEF-Ponytail04", 0, x * .3, z * .9 + Math.cos(T * 1.6) * .02);
      a.turn("DEF-Ribbon01.L", sway * .8, 0, z * .85);
      a.turn("DEF-Ribbon01.R", -sway * .8, 0, z * .85);
      a.turn("DEF-Bell", 0, 0, z * 1.6);
    },
    live(one, T, dt, o) {
      const a = one.actor, [amp, speed] = WAG[one.mood] || WAG.idle, k = 1 - Math.exp(-dt * 4);
      wag.a += (amp + Math.max(0, o.beat - .3) * .08 - wag.a) * k;
      wag.s += (speed - wag.s) * k;
      wag.p += wag.s * dt;
      if ((wag.next -= dt) < 0) { wag.next = 2 + Math.random() * 4; wag.flick = 1; }
      wag.flick = Math.max(0, wag.flick - dt * 2.6);
      const near = one.state.base === "idle" ? .4 : 1;
      for (const [s, d] of [["L", 1], ["R", -1]]) for (let i = 1; i < 7; i++) {
        const w = Math.sin(wag.p - i * .75 + (d > 0 ? 0 : 1.3)), f = i > 4 ? Math.sin(wag.flick * Math.PI * 3) * wag.flick * .45 : 0, side = d > 0 ? near : 1;
        a.turn(`DEF-Tail0${i}.${s}`, Math.cos(wag.p * .7 - i * .6) * wag.a * .45, w * wag.a * (.5 + i * .14) * side + f * d * side, w * wag.a * .35 * d * side);
      }
      if (a.name === "wash" && (a.face.Mouth_Aa1 || 0) > .04) {
        const open = a.face.Mouth_Aa1;
        a.extra.Mouth_TeethOFF = Math.min(1, open * 5);
        a.extra.Mouth_Aa1 = Math.min(.84, open * 1.18);
      } else if (a.name === "blep") {
        const open = a.face.Mouth_Aa1 || 0, off = a.face.Mouth_TeethOFF || 0;
        if (open > .03 || off > .03) {
          a.extra.Mouth_TeethOFF = Math.min(1, Math.max(off, open * 4));
          a.extra.Mouth_Aa1 = Math.min(.62, open * 1.68);
        }
        if (open > .2 && !o.still) {
          a.turn("DEF-Tongue02", Math.sin(T * 5.2) * .05, Math.sin(T * 3.8) * .06, 0);
          a.turn("DEF-Tongue03", Math.sin(T * 5.2 - .6) * .07, 0, 0);
        }
      } else if (a.name === "mlem") {
        const open = a.face.Mouth_Aa1 || 0, off = a.face.Mouth_TeethOFF || 0;
        if (open > .02 || off > .02) {
          a.extra.Mouth_TeethOFF = 1;
          a.extra.Mouth_Aa1 = Math.max(open, off * .56);
        }
      }
      if (a.name === "stroke" && a.time > 1 && a.time < 3.9) cat.comfort(dt);
      if (one.near > .9) a.turn("DEF-Head", 0, Math.sin(T * 5.2) * .03, Math.sin(T * 2.6) * .035);
    },
  });
  me.zone("DEF-Head", "head", new THREE.SphereGeometry(.135, 14, 10), 0, .09, 0);
  for (const s of ["L", "R"]) for (const n of [2, 3, 4, 5, 6]) me.zone(`DEF-Tail0${n}.${s}`, "tail", new THREE.CylinderGeometry(.03, .03, .11, 8), 0, .05, 0);
  me.zone(null, "body", new THREE.BoxGeometry(.26, .4, .24), 0, .2, 0);

  const { spot, state } = me, floorY = vac.deck + .062, tick = me.tick;
  const sit = () => { spot.x = vac.at.x; spot.y = floorY; spot.z = vac.at.z; spot.yaw = vac.state.h; };
  const tour = o => {
    const left = trip.laps-- > 0;
    if (left) { const a = trip.laps; vac.drive([-1, 1.5, 1.7, -.7][a % 4], [4.5, 4.7, 2.8, 3][a % 4], null, () => tour(o)); return; }
    if (trip.hug) { trip.hug = false; vac.drive(PERCH.x, PERCH.z + .5, () => Math.atan2(trip.cam.x - vac.at.x, trip.cam.z - vac.at.z), () => { me.act("hug"); trip.on = "hug"; }); return; }
    vac.drive(PERCH.x, PERCH.z, .3, () => { trip.on = "up"; trip.t = 0; trip.from = { ...spot }; state.base = "idle"; me.go("leapup", .2); });
  };
  me.after = name => name === "leap" ? "ride" : null;
  Object.defineProperty(me, "riding", { get: () => !!trip.on });
  me.ride = () => { if (trip.on || me.busy) return false; trip.on = "call"; state.asleep = false; vac.drive(PERCH.x, PERCH.z, .3, () => { trip.on = "down"; trip.t = 0; me.go("leap", .15); }); return true; };
  me.tick = (T, dt, o) => {
    trip.cam = o.cam.position;
    if (!o.still && !o.quiet && !trip.on && !o.sleepy && me.actor.name === "idle" && (trip.next -= dt) < 0) { trip.next = (o.late ? 110 : 240) + Math.random() * 90; me.ride(); }
    if (trip.on === "call" && me.actor.name !== "idle" && !me.busy) me.go("idle", .4);
    if (trip.on === "down" || trip.on === "up") {
      trip.t += dt;
      const down = trip.on === "down", k = down ? soft(trip.t, .36, 1.06) : soft(trip.t, .14, .84), m = down ? k : 1 - k, arc = Math.sin(k * Math.PI), to = { x: vac.at.x, y: floorY, z: vac.at.z, yaw: vac.state.h };
      for (const c of ["x", "z", "yaw"]) spot[c] = HOME[c] + (to[c] - HOME[c]) * (c === "z" ? Math.min(1, m * 1.7) : m);
      const drop = down ? k * k : 1 - Math.sqrt(k);
      spot.y = HOME.y + (to.y - HOME.y) * (down ? drop : (1 - k) * (1 - k)) + arc * .7;
      if (trip.t > 1.2) {
        if (down) { trip.on = "ride"; state.base = "ride"; trip.hug = o.close; trip.laps = o.close ? 2 : 7; vac.state.bump = 1; tour(o); }
        else { trip.on = ""; Object.assign(spot, HOME); vac.free(); }
      }
    } else if (trip.on === "ride" || trip.on === "hug") {
      sit();
      if (trip.on === "hug" && me.actor.name !== "ridehug") { trip.on = "ride"; trip.laps = 3; tour(o); }
      me.root.rotation.z = 0;
    }
    tick(T, dt, o);
    const r = trip.on === "ride" ? Math.max(-.12, Math.min(.12, -vac.state.turn * .05)) : 0;
    me.root.rotation.z += (r - me.root.rotation.z) * (1 - Math.exp(-dt * 6));
    me.label[0] = me.root.position.x;
    me.label[1] = me.root.position.y - .1;
    me.label[2] = me.root.position.z + .96;
  };
  return me;
}
