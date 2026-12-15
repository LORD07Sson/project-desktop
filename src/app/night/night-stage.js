import * as THREE from "three";
import { mesh, bake, dice, canvas, tex, tagRough } from "./night-kit.js";

export const TAU = Math.PI * 2;
export const rnd = (a, b) => a + Math.random() * (b - a);
export const ease = t => t * t * (3 - 2 * t);
export const ramp = (a, b, x) => ease(Math.max(0, Math.min(1, (x - a) / (b - a))));
export const GLOW_VS = "varying vec3 vP,vN,vV;void main(){vP=position;vec4 p=modelViewMatrix*vec4(position,1.);vN=normalize(normalMatrix*normal);vV=normalize(-p.xyz);gl_Position=projectionMatrix*p;}";
const CAVE_FS = "uniform vec3 uAt;uniform float uK,uR;varying vec3 vP,vN,vV;void main(){float d=length(vP-uAt)/uR;vec3 c=mix(vec3(1.,.5,.07),vec3(.8,.1,.004),smoothstep(.1,1.05,d));gl_FragColor=vec4(c*(uK*(.95+2.1/(1.+5.*d*d))+.02),1.);}";
const SKIN_FS = "uniform vec3 uC;uniform float uK,uE;varying vec3 vP,vN,vV;void main(){float f=clamp(abs(dot(normalize(vN),normalize(vV))),0.,1.);gl_FragColor=vec4(uC*uK*mix(1.,pow(f,1.5),uE),1.);}";
const OVERLAY = { blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, toneMapped: false };

function softDot() {
  const [c, x] = canvas(64, 64), g = x.createRadialGradient(32, 32, 1, 32, 32, 31);
  [[0, 1], [.1, .85], [.5, .28], [1, 0]].forEach(([at, v]) => g.addColorStop(at, `rgba(255,255,255,${v})`));
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 64);
  return tex(c);
}

function fire() {
  const [c, x] = canvas(64, 128), g = x.createRadialGradient(32, 92, 2, 32, 78, 46);
  [[0, "rgba(255,255,235,1)"], [.22, "rgba(255,214,110,1)"], [.5, "rgba(255,130,30,.75)"], [1, "rgba(255,60,0,0)"]].forEach(q => g.addColorStop(...q));
  x.fillStyle = g;
  x.beginPath();
  x.moveTo(32, 2);
  x.bezierCurveTo(40, 40, 60, 66, 56, 96);
  x.bezierCurveTo(52, 124, 12, 124, 8, 96);
  x.bezierCurveTo(4, 66, 24, 40, 32, 2);
  x.fill();
  return tex(c);
}

export function stage({ kit }, scene) {
  const all = new THREE.Group(), front = new THREE.Group(), seat = new THREE.Group(), fixed = [new THREE.Group(), new THREE.Group()], dot = softDot();
  const things = new Map(), ticks = [], solids = [[], []], lamps = [], lights = [];
  all.add(front, fixed[0], seat);
  front.add(fixed[1]);
  scene.add(all);

  const place = (o, [x, y, z], { rx = 0, ry = 0, rz = 0, s = 1 } = {}) => { o.position.set(x, y, z); o.rotation.set(rx, ry, rz); o.scale.setScalar(s); return o; };
  const swarm = (geo, mat, n, rough) => {
    const m = new THREE.InstancedMesh(geo, mat, n);
    m.onBeforeRender = tagRough;
    m.userData.rough = rough;
    m.frustumCulled = false;
    return m;
  };

  const S = {
    kit, all, front, seat, things, ticks, solids, lamps, lights, dot, place, swarm,
    done() { fixed.forEach(bake); },
    put(name, at, o = {}) { const m = place(kit.make(name, o.paint), at, o); fixed[o.floor ? 1 : 0].add(m); return m; },
    live(at, o = {}, ...names) {
      const g = place(new THREE.Group(), at, o);
      names.forEach(n => g.add(kit.make(n, o.paint)));
      (o.in || (o.floor ? front : all)).add(g);
      return g;
    },
    hot(id, parent, [x, y, z, w, h, d], click) {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), new THREE.MeshBasicMaterial({ visible: false }));
      m.position.set(x, y, z);
      m.userData.pick = { kind: "season", i: id };
      m.layers.set(1);
      parent.add(m);
      things.set(id, click);
      return m;
    },
    sway(name, at, o = {}, power = 2.2) {
      const g = S.live(at, o, name), rest = g.rotation.z;
      let a = 0, v = 0;
      ticks.push((T, dt) => {
        if (!a && !v) return;
        v += (-a * 190 - v * 5) * dt;
        a += v * dt;
        if (Math.abs(a) + Math.abs(v) < 1e-4) a = v = 0;
        g.rotation.z = rest + a;
      });
      return Object.assign(() => { v += (Math.random() > .5 ? 1 : -1) * power; }, { g });
    },
    solid(floor, p) { solids[floor ? 1 : 0].push(p); return p; },
    bulb(parent, color, power, reach, at) {
      const l = new THREE.PointLight(color, power, reach, 1.6);
      l.position.set(...at);
      parent.add(l);
      lights.push(l);
      return l;
    },

    many(name, list, parent, colors) {
      const m = swarm(kit.geometry(name), kit.season, list.length, .6), o = new THREE.Object3D(), up = new THREE.Vector3(0, 1, 0), d = new THREE.Vector3(), turn = new THREE.Quaternion();
      list.forEach((q, i) => {
        o.position.set(...q.p);
        if (q.d) o.quaternion.setFromUnitVectors(up, d.set(...q.d).normalize()).multiply(turn.setFromAxisAngle(up, q.spin || 0));
        else o.rotation.set(...q.r);
        o.scale.setScalar(q.s);
        o.updateMatrix();
        m.setMatrixAt(i, o.matrix);
        m.setColorAt(i, new THREE.Color(colors[i % colors.length]));
      });
      parent.add(m);
      return m;
    },

    drift(name, { n, size, colors, fall, sway, lie = .012 }) {
      const { rr } = dice(17), m = swarm(kit.geometry(name), kit.season, n, .7), o = new THREE.Object3D();
      const bits = Array.from({ length: n }, (_, i) => {
        m.setColorAt(i, new THREE.Color(colors[i % colors.length]));
        return { x: rr(-11, 11), y: rr(0, 10), z: rr(1.75, 8), vx: 0, vy: -fall, vz: 0, a: rr(0, TAU), b: rr(0, TAU), w: rr(.7, 1.5), s: rr(...size), rest: 0, hot: 0 };
      });
      all.add(m);
      let next = 0;
      ticks.push((T, dt, { eye }) => {
        bits.forEach((b, i) => {
          if (b.rest > 0) {
            b.rest -= dt;
            if (b.rest <= 0) Object.assign(b, { x: rnd(-11, 11), y: rnd(9.6, 11), z: rnd(1.75, 8), vx: 0, vy: -fall, vz: 0, hot: 0 });
          } else if (dt) {
            const k = 1 - Math.exp(-dt * (b.hot ? 1.5 : 3));
            b.vx += (Math.sin(T * b.w + b.a) * sway - b.vx) * k;
            b.vz += (Math.cos(T * b.w * .7 + b.b) * sway * .5 - b.vz) * k;
            b.vy += (-fall * (1 + .4 * Math.sin(T * 2 * b.w + b.b)) - b.vy) * k;
            b.x += b.vx * dt;
            b.y += b.vy * dt;
            b.z = Math.max(1.6, b.z + b.vz * dt);
            b.a += dt * b.w * 1.3;
            b.b += dt * b.w * .9;
            if (b.y < lie) { b.y = lie + (i % 7) * .0012; b.rest = rnd(2, 7); b.vx = b.vz = 0; }
          }
          const lies = b.rest > 0;
          o.position.set(b.x, b.y, b.z);
          o.rotation.set(lies ? 0 : Math.sin(b.a) * 1.2, b.b, lies ? 0 : Math.cos(b.a * .8) * 1.1);
          o.scale.setScalar(b.s * (lies ? Math.min(1, b.rest * 1.5) : 1) * THREE.MathUtils.smoothstep(o.position.distanceTo(eye), .75, 1.6));
          o.updateMatrix();
          m.setMatrixAt(i, o.matrix);
        });
        m.instanceMatrix.needsUpdate = true;
      });
      return (x, y, z, count, power = 1) => {
        for (let i = 0; i < count; i++) {
          const a = rnd(0, TAU), q = rnd(.4, 1.9) * power;
          Object.assign(bits[next++ % n], { x: x + rnd(-.3, .3), y: y + rnd(-.25, .35), z: z + rnd(-.1, .3), vx: Math.cos(a) * q, vy: rnd(1, 3.2) * power, vz: Math.abs(Math.sin(a)) * q * .9, rest: 0, hot: 1 });
        }
      };
    },

    wave(m, move) {
      const a = m.geometry.attributes.position, base = a.array.slice();
      ticks.push(T => { move(a.array, base, T); a.needsUpdate = true; });
      m.frustumCulled = false;
    },

    flame(parent, at, s) {
      const f = new THREE.Sprite(new THREE.SpriteMaterial({ map: fire(), color: new THREE.Color(1.9, 1.6, 1.4), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false })), seed = Math.random() * 50, q = { k: 1, goal: 1, flick: 1 };
      f.center.set(.5, .06);
      f.position.set(...at);
      f.layers.set(1);
      parent.add(f);
      ticks.push((T, dt) => {
        q.k += (q.goal - q.k) * (1 - Math.exp(-dt * 7));
        q.flick = .86 + .1 * Math.sin(T * 9 + seed) * Math.sin(T * 5.3 + seed * 2) + .07 * Math.sin(T * 23 + seed);
        f.visible = q.k > .03;
        f.scale.set(s * .5 * (1.1 - .1 * q.flick) * q.k, s * q.flick * q.k, 1);
        f.material.rotation = Math.sin(T * 3.1 + seed) * .05;
      });
      return q;
    },

    puffs(parent, at, { n, color, size, rise, spread, alpha, add = false }) {
      const q = { boost: 0 }, list = Array.from({ length: n }, (_, i) => {
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: dot, color, transparent: true, depthWrite: false, opacity: 0, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending, toneMapped: false }));
        s.layers.set(1);
        parent.add(s);
        return { s, t: i / n, x: rnd(-1, 1), z: rnd(-1, 1), w: rnd(.8, 1.2) };
      });
      ticks.push((T, dt) => {
        q.boost = Math.max(0, q.boost - dt * .7);
        list.forEach(p => {
          p.t += dt * .28 * p.w * (1 + q.boost);
          if (p.t > 1) { p.t -= 1; p.x = rnd(-1, 1); p.z = rnd(-1, 1); }
          p.s.position.set(at[0] + p.x * spread + Math.sin(T * 1.1 + p.x * 9) * .05 * p.t, at[1] + p.t * rise * (1 + q.boost * .4), at[2] + p.z * spread);
          p.s.scale.setScalar(size * (.35 + p.t));
          p.s.material.opacity = Math.sin(p.t * Math.PI) * alpha * (1 + q.boost);
        });
      });
      return q;
    },

    skin(name, keep, color, k, edge) {
      const g = kit.only(kit.geometry(name), name, keep), u = { uC: { value: new THREE.Color(color) }, uK: { value: k }, uE: { value: edge } };
      const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: u, vertexShader: GLOW_VS, fragmentShader: SKIN_FS, ...OVERLAY }));
      m.layers.set(1);
      return { m, u };
    },

    jack(name, at, o, light) {
      const g = S.live(at, o), shell = kit.make(name), box = new THREE.Box3().setFromBufferAttribute(shell.geometry.attributes.position), h = box.max.y * .74, r = box.max.x, s = o.s, c = Math.cos(o.ry), n = Math.sin(o.ry);
      const u = { uAt: { value: new THREE.Vector3(0, h * .4, 0) }, uK: { value: 1 }, uR: { value: r * 1.15 } }, q = { on: true, k: 1, hop: 0 }, seed = Math.random() * 40;
      kit.only(shell.geometry, name, k => k !== "gold");
      g.add(shell, mesh(kit.only(kit.geometry(name), name, k => k === "gold"), new THREE.ShaderMaterial({ uniforms: u, vertexShader: GLOW_VS, fragmentShader: CAVE_FS, side: THREE.DoubleSide, toneMapped: false })));
      const lamp = light && { p: { x: at[0] + n * r * s * 1.12, y: at[1] + h * s * .5, z: at[2] + c * r * s * 1.12 }, u: { x: r * s * .55 * c, y: 0, z: -r * s * .55 * n }, v: { x: 0, y: h * s * .3, z: 0 }, c: [0, 0, 0], floor: o.floor }, l = light && S.bulb(g, "#ff8a2c", 0, 4, [0, h * .7, r * 1.6]);
      if (lamp) lamps.push(lamp);
      ticks.push((T, dt) => {
        q.k += ((q.on ? 1 : 0) - q.k) * (1 - Math.exp(-dt * 8));
        q.hop = Math.max(0, q.hop - dt * 2.4);
        const f = q.k * (.84 + .12 * Math.sin(T * 7.3 + seed) * Math.sin(T * 4.1 + seed) + .08 * Math.sin(T * 19 + seed));
        u.uK.value = f * 1.25;
        g.position.y = at[1] + Math.sin(q.hop * Math.PI) * .16;
        g.rotation.z = Math.sin(q.hop * 9) * .07 * q.hop;
        if (!light) return;
        lamp.c = [light * f, light * .36 * f, light * .06 * f];
        l.intensity = f * 5;
      });
      S.hot(name, g, [0, h * .55, 0, r * 2, h * 1.3, r * 2], sfx => { q.on = !q.on; q.hop = 1; sfx("lamp"); });
      if (!o.in) S.solid(o.floor, { x: at[0], y: at[1] + h * s * .5, z: at[2], kind: 1, hx: Math.min(r, h * .56) * s, color: [.38, .13, .02] });
    },
  };
  return S;
}
