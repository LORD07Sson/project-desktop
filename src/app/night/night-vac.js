import * as THREE from "three";
import { mesh, glow, canvas, tex, dice } from "./night-kit.js";
import { SOFA } from "./night-sofa.js";

const DOCK = { x: -.86, z: 1.78 };
const AREA = { left: -1.9, right: 3.4, near: 5.3, far: 1.85 };
const R = .5;
const DECK = .2;
const GX = 14, GZ = 10;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
let clear = [];
export const keepClear = list => { clear = list; };
const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));

function blocked(x, z) {
  if (x < AREA.left || x > AREA.right || z < AREA.far || z > AREA.near) return true;
  if (clear.some(([a, b, r]) => Math.hypot(x - a, z - b) < r + R)) return true;
  const dx = x - SOFA.x, dz = z - SOFA.z, c = Math.cos(SOFA.yaw), s = Math.sin(SOFA.yaw), lx = dx * c - dz * s, lz = dx * s + dz * c;
  if (Math.abs(lx) < 1.12 + R && lz > -.62 - R && lz < (Math.abs(lx - .36) < .95 ? 1.2 : .56) + R) return true;
  return Math.abs(x - DOCK.x) < .34 + R && z < DOCK.z + .2 + R;
}

function onRug(x, z) {
  const dx = x - SOFA.x, dz = z - SOFA.z, c = Math.cos(SOFA.yaw), s = Math.sin(SOFA.yaw), lx = dx * c - dz * s, lz = dx * s + dz * c;
  return Math.abs(lx) < 2.28 && Math.abs(lz) < 1.42;
}

const LIQUID_VS = "varying vec2 vUv; varying vec3 vP; void main(){ vUv=uv; vP=position; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.); }";
const LIQUID_FS = `
uniform float uT,uLevel,uActive; uniform vec3 uCol,uTop; varying vec2 vUv; varying vec3 vP;
void main(){
  float wave=sin(vUv.x*14.+uT*(2.2+uActive*5.5))*.014*(.5+uActive*1.2)+cos(vUv.x*23.-uT*(3.1+uActive*4.))*.008;
  float h=clamp(uLevel+wave,0.04,0.96);
  if(vUv.y>h) discard;
  float edge=smoothstep(h-.045,h,vUv.y);
  float bub=0.;
  for(int i=0;i<6;i++){
    float fi=float(i), bx=fract(fi*.37+.18+sin(uT*.7+fi)*.04), by=fract(uT*(.14+uActive*.42+fi*.03)+fi*.29)*h;
    float d=length(vec2((vUv.x-bx)*1.1,vUv.y-by));
    bub+=smoothstep(.042,.012,d)*(.28+uActive*.55);
  }
  vec3 c=mix(uCol*.68,uCol*1.12,vUv.y);
  c=mix(c,uTop,edge*.78)+vec3(.55,.85,1.)*bub*.45;
  float a=mix(.58,.86,edge)+bub*.18;
  gl_FragColor=vec4(c,clamp(a,0.,0.92));
}`;

function liquidMat(col, top) {
  return new THREE.ShaderMaterial({
    vertexShader: LIQUID_VS, fragmentShader: LIQUID_FS, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uT: { value: 0 }, uLevel: { value: .82 }, uActive: { value: 0 }, uCol: { value: new THREE.Color(col) }, uTop: { value: new THREE.Color(top) } },
  });
}

function chemLabel() {
  const [c, x] = canvas(128, 128);
  x.fillStyle = "rgba(10,32,42,.82)";
  x.fillRect(0, 0, 128, 128);
  x.strokeStyle = "#5cf2d6";
  x.lineWidth = 4;
  x.strokeRect(6, 6, 116, 116);
  x.fillStyle = "#5cf2d6";
  x.font = "700 30px sans-serif";
  x.textAlign = "center";
  x.fillText("H2O+", 64, 52);
  x.fillStyle = "#e6fff9";
  x.font = "700 20px sans-serif";
  x.fillText("ХИМИЯ", 64, 92);
  return tex(c);
}

export function vacuum(ctx, scene, mirror) {
  const { kit } = ctx, g = new THREE.Group(), body = new THREE.Group(), paint = { shell: ["#a9a5b4", .34], panel: ["#2b2734", .42], accent: ["#d7ff3e", .34], button: ["#c9c6d2", .32], gold: ["#d7ff3e", .4], chrome: ["#bdb9c8", .2, .85] };
  const shell = kit.make("vacuum", paint), brush = kit.make("sidebrush", paint, .34, .012, .27);
  body.add(shell, brush);
  const ring = mesh(new THREE.TorusGeometry(.102, .0035, 8, 48), glow("#d7ff3e", 1.4), 0, .2695, -.12), bar = mesh(new THREE.BoxGeometry(.3, .004, .01), glow("#d7ff3e", 1.2), 0, .2005, .265);
  ring.rotation.x = Math.PI / 2;
  const mopGlow = mesh(new THREE.CircleGeometry(.34, 24), new THREE.MeshBasicMaterial({ color: "#38b6ff", transparent: true, opacity: .16, depthWrite: false, blending: THREE.AdditiveBlending }), 0, .007, -.08);
  mopGlow.rotation.x = -Math.PI / 2;
  [ring, bar, mopGlow].forEach(m => m.layers.set(1));
  body.add(ring, bar, mopGlow);
  g.add(body);
  g.position.set(DOCK.x, 0, DOCK.z + .42);
  scene.add(g);

  const dock = new THREE.Group();
  dock.add(kit.make("dock", paint));
  const led = mesh(new THREE.CircleGeometry(.018, 20), glow("#d7ff3e", 1.3), 0, .3, .057);
  led.layers.set(1);
  dock.add(led);

  const glassMat = new THREE.MeshPhysicalMaterial({ color: "#d8f2ff", transparent: true, opacity: .2, roughness: .08, metalness: .05, depthWrite: false });
  const cleanMat = liquidMat("#2ca6ff", "#a8e4ff"), chemMat = liquidMat("#22e0b8", "#b2fff0"), dirtyMat = liquidMat("#6d7568", "#9ea392");
  cleanMat.uniforms.uLevel.value = .88;
  chemMat.uniforms.uLevel.value = .78;
  dirtyMat.uniforms.uLevel.value = .16;
  const tankGeoA = new THREE.BoxGeometry(.12, .22, .072), tankGeoB = new THREE.BoxGeometry(.092, .2, .064), tankGeoC = new THREE.BoxGeometry(.11, .22, .072);
  const cleanLiq = mesh(tankGeoA, cleanMat, -.136, .555, -.008);
  const cleanShell = mesh(new THREE.BoxGeometry(.128, .232, .08), glassMat, -.136, .56, -.008);
  const chemLiq = mesh(tankGeoB, chemMat, .008, .545, -.006);
  const chemShell = mesh(new THREE.BoxGeometry(.1, .212, .072), glassMat, .008, .55, -.006);
  const chemCap = mesh(new THREE.CylinderGeometry(.024, .026, .024, 16), new THREE.MeshStandardMaterial({ color: "#e8eef5", roughness: .35 }), .008, .668, -.006);
  const chemTag = mesh(new THREE.PlaneGeometry(.078, .078), new THREE.MeshBasicMaterial({ map: chemLabel(), transparent: true, opacity: .9 }), .008, .55, .031);
  const dirtyLiq = mesh(tankGeoC, dirtyMat, .142, .555, -.008);
  const dirtyShell = mesh(new THREE.BoxGeometry(.118, .232, .08), glassMat, .142, .56, -.008);
  const frontGlass = mesh(new THREE.PlaneGeometry(.425, .265), new THREE.MeshPhysicalMaterial({ color: "#cceaff", transparent: true, opacity: .12, roughness: .06, depthWrite: false }), 0, .56, .048);
  const bayLight = new THREE.PointLight("#5ec8ff", .45, .9, 2);
  bayLight.position.set(0, .58, .08);
  [cleanLiq, cleanShell, chemLiq, chemShell, chemCap, chemTag, dirtyLiq, dirtyShell, frontGlass].forEach(x => { x.layers.set(1); dock.add(x); });
  dock.add(bayLight);
  dock.position.set(DOCK.x, 0, DOCK.z - .02);
  scene.add(dock);

  const ghost = new THREE.MeshBasicMaterial({ visible: false }), hit = new THREE.Mesh(new THREE.CylinderGeometry(.56, .56, .34, 24), ghost);
  hit.position.y = .15;
  hit.userData.pick = { kind: "vac" };
  hit.userData.part = { id: "body" };
  hit.layers.set(1);
  g.add(hit);

  const DUST_N = 44, { rnd, rr } = dice(909);
  const dustGeo = new THREE.CircleGeometry(.026, 7);
  dustGeo.rotateX(-Math.PI / 2);
  const dustMat = new THREE.MeshStandardMaterial({ color: "#c2b8a8", roughness: .95, transparent: true, opacity: .62, depthWrite: false });
  const dustMesh = new THREE.InstancedMesh(dustGeo, dustMat, DUST_N);
  dustMesh.layers.set(1);
  dustMesh.frustumCulled = false;
  scene.add(dustMesh);
  const dust = [], oM = new THREE.Object3D();
  function spawnDust(d) {
    for (let k = 0; k < 40; k++) {
      const x = rr(AREA.left + .18, AREA.right - .18), z = rr(AREA.far + .22, AREA.near - .18);
      if (!blocked(x, z) && !onRug(x, z)) { d.x = x; d.z = z; d.s = rr(.65, 1.45); d.alive = true; d.suck = 0; d.wait = 0; return; }
    }
    d.alive = false;
  }
  for (let i = 0; i < DUST_N; i++) {
    const d = { x: 0, z: 0, s: 1, alive: false, suck: 0, wait: 0, r: rnd() * 6.28 };
    spawnDust(d);
    dust.push(d);
  }
  const syncDust = () => {
    dust.forEach((d, i) => {
      if (!d.alive) { oM.scale.setScalar(0); oM.position.set(0, -1, 0); }
      else { oM.position.set(d.x, .005 + d.suck * .04, d.z); oM.rotation.set(0, d.r, 0); oM.scale.setScalar(d.s * (1 - d.suck * .85)); }
      oM.updateMatrix();
      dustMesh.setMatrixAt(i, oM.matrix);
    });
    dustMesh.instanceMatrix.needsUpdate = true;
  };
  syncDust();

  const seen = new Float32Array(GX * GZ);
  const cellAt = (x, z) => {
    const ix = clamp(Math.floor((x - AREA.left) / (AREA.right - AREA.left) * GX), 0, GX - 1);
    const iz = clamp(Math.floor((z - AREA.far) / (AREA.near - AREA.far) * GZ), 0, GZ - 1);
    return iz * GX + ix;
  };
  const cellCenter = (ix, iz) => [AREA.left + (ix + .5) / GX * (AREA.right - AREA.left), AREA.far + (iz + .5) / GZ * (AREA.near - AREA.far)];

  const S = { mode: "dock", h: 0, v: 0, turn: 0, goal: 0, rest: 16 + Math.random() * 14, area: 0, power: 1, water: 1, tankWater: .88, dirtyWater: .16, dustCount: 0, back: 0, way: [], done: null, bump: 0, tilt: 0, wait: 0, spotT: 0, washT: 0, lane: 1, wetT: 0, stuck: 0, lx: DOCK.x, lz: DOCK.z + .42 };
  const prims = [{ x: 0, y: .1, z: 0, hx: .43, hy: .1, hz: .43, yaw: 0, color: [.6, .58, .64] }, { x: DOCK.x, y: .41, z: DOCK.z - .14, hx: .31, hy: .41, hz: .17, color: [.6, .58, .64] }];
  const p = g.position;

  function pickSmartTarget() {
    let bestD = 2.5, best = null;
    for (const d of dust) {
      if (!d.alive || d.suck > 0) continue;
      const dist = Math.hypot(d.x - p.x, d.z - p.z);
      if (dist < bestD && !blocked(d.x, d.z)) { bestD = dist; best = [d.x, d.z]; }
    }
    if (best) return best;
    let bestScore = Infinity;
    for (let iz = 0; iz < GZ; iz++) for (let ix = 0; ix < GX; ix++) {
      const [cx, cz] = cellCenter(ix, iz);
      if (blocked(cx, cz)) continue;
      const vis = seen[iz * GX + ix];
      const d = Math.hypot(cx - p.x, cz - p.z);
      const lanePen = Math.abs(cz - p.z) * 1.4 + (S.lane * (cx - p.x) < 0 ? .8 : 0);
      const sc = vis * 12 + d + lanePen;
      if (sc < bestScore) { bestScore = sc; best = [cx, cz]; }
    }
    if (best && Math.abs(best[0] - p.x) < .25) S.lane *= -1;
    return best || [1.2, 3.6];
  }

  function clearAngle(want) {
    for (const off of [0, .35, -.35, .7, -.7, 1.15, -1.15, 1.6, -1.6, 2.2, -2.2, Math.PI]) {
      const a = want + off;
      let ok = true;
      for (let d = .2; d <= .62; d += .18) if (blocked(p.x + Math.sin(a) * d, p.z + Math.cos(a) * d)) { ok = false; break; }
      if (ok) return a;
    }
    return null;
  }

  function route(x, z) {
    const behind = p.z < DOCK.z + R + .3 && Math.abs(p.x - DOCK.x) > .5 && Math.abs(x - DOCK.x) < 1.2;
    return behind ? [[p.x, DOCK.z + 1.4], [x, z]] : [[x, z]];
  }
  const steer = (a, dt, rate) => { const d = wrap(a - S.h), m = clamp(d, -rate * dt, rate * dt); S.h += m; S.turn += (m / Math.max(dt, .001) - S.turn) * (1 - Math.exp(-dt * 8)); return Math.abs(d); };

  return {
    g, hits: [hit], prims, state: S, deck: DECK,
    get at() { return p; },
    get mode() { return S.mode; },
    get moving() { return S.v > .05; },
    start() { if (S.mode === "ride") return; S.mode = "clean"; S.rest = 85 + Math.random() * 45; S.way = []; S.stuck = 0; if (Math.abs(p.x - DOCK.x) < .85 && p.z < DOCK.z + .95) { S.way = [[DOCK.x + .55, DOCK.z + 1.65]]; S.mode = "leave"; } },
    pause() { if (S.mode === "ride") return; S.mode = S.mode === "pause" ? "clean" : "pause"; },
    home() { if (S.mode === "ride" || S.mode === "dock" || S.mode === "wash") return; S.mode = "home"; S.way = route(DOCK.x, DOCK.z + 1.5); },
    drive(x, z, face, done) { S.mode = "ride"; S.way = route(x, z); if (Math.abs(p.x - DOCK.x) < .2 && p.z < DOCK.z + .6) S.way.unshift([DOCK.x, DOCK.z + 1.5]); S.face = face; S.done = done; },
    free() { S.mode = "clean"; S.rest = 30; S.way = []; S.done = null; },
    beep() { S.beep = 1; },
    away() { if (S.mode === "ride" || S.mode === "dock" || S.mode === "wash" || p.x > .9) return; S.mode = "leave"; S.way = [[1.85, 3.6]]; S.spin = false; S.back = 0; S.spotT = 0; },
    tick(T, dt, o) {
      const step = v => { S.v += (v - S.v) * (1 - Math.exp(-dt * 5)); const x = clamp(p.x + Math.sin(S.h) * S.v * dt, AREA.left + .02, AREA.right - .02), z = clamp(p.z + Math.cos(S.h) * S.v * dt, AREA.far + .02, AREA.near - .02); if (!blocked(x, z) || S.back > 0 || S.mode === "home" || S.mode === "leave" || S.mode === "ride") { p.x = x; p.z = z; } S.area += Math.abs(S.v) * dt * .9 / 4; };
      const follow = (speed, rate) => { const [x, z] = S.way[0], d = Math.hypot(x - p.x, z - p.z), off = steer(Math.atan2(x - p.x, z - p.z), dt, rate); step(speed * clamp(1.25 - off * 1.1, .05, 1) * clamp(d * 1.6, .3, 1)); if (d < .18) S.way.shift(); return !S.way.length; };
      const busy = S.mode !== "dock" && S.mode !== "pause" && S.mode !== "wash";
      const mopping = (S.mode === "clean" || S.mode === "spot") && S.water > .05 && !o.still;
      if (mirror) mirror.dry(dt);
      if (o.still) { S.v = 0; }
      else if (S.mode === "dock") {
        S.v = 0; S.turn *= .9;
        S.power = Math.min(1, S.power + dt / 50);
        if (!o.quiet && (S.rest -= dt) < 0) this.start();
      } else if (S.mode === "wash") {
        S.v = 0; S.turn *= .9;
        S.washT -= dt;
        S.water = Math.min(1, S.water + dt / 4.2);
        S.tankWater = Math.max(.22, S.tankWater - dt * .014);
        S.dirtyWater = Math.min(.88, S.dirtyWater + dt * .014);
        if (S.washT <= 0) {
          S.mode = "dock";
          S.rest = 45 + Math.random() * 45;
          if (S.tankWater <= .25) { S.tankWater = .9; S.dirtyWater = .14; }
          o.close && o.sfx("click");
        }
      } else if (S.mode === "pause") { step(0); S.turn *= .9; }
      else if (S.mode === "leave") { if (follow(.85, 2.5)) { S.mode = "clean"; S.way = []; } }
      else if (S.mode === "spot") {
        S.spotT -= dt;
        S.h += Math.sin(T * 14) * dt * 1.8;
        step(.18);
        if (S.spotT <= 0) S.mode = "clean";
      } else if (S.mode === "clean") {
        S.power = Math.max(.18, S.power - dt / 420);
        S.water = Math.max(.1, S.water - dt / 115);
        seen[cellAt(p.x, p.z)] = Math.min(3, seen[cellAt(p.x, p.z)] + dt * .6);
        if (((S.rest -= dt) < 0 || S.water < .16 || S.power < .22) && !o.quiet) this.home();
        else if (S.back > 0) { S.back -= dt; step(-.48); if (S.back <= 0) S.way = [pickSmartTarget()]; }
        else {
          if (!S.way.length || Math.hypot(S.way[0][0] - p.x, S.way[0][1] - p.z) < .24) S.way = [pickSmartTarget()];
          const [tx, tz] = S.way[0], want = Math.atan2(tx - p.x, tz - p.z), safe = clearAngle(want);
          if (safe === null) { S.back = .35; S.v = 0; S.bump = 1; S.way = []; if (o.close) o.sfx("drum"); }
          else {
            const off = steer(safe, dt, 2.6);
            step(.96 * clamp(1.2 - off * .95, .12, 1));
          }
        }
        if (Math.hypot(p.x - S.lx, p.z - S.lz) > .04) { S.lx = p.x; S.lz = p.z; S.stuck = 0; }
        else if ((S.stuck += dt) > .85) { S.stuck = 0; S.back = 0; S.mode = "leave"; S.way = [[1.4, 3.6]]; }
      } else if (S.mode === "home") {
        if (S.way.length) follow(1.05, 2.3);
        else if (steer(0, dt, 1.9) < .03) {
          S.h = 0; step(-.45); p.x += (DOCK.x - p.x) * (1 - Math.exp(-dt * 4));
          if (p.z <= DOCK.z + .42) { p.z = DOCK.z + .42; S.mode = "wash"; S.washT = 4.5; o.close && o.sfx("click"); }
        } else step(0);
      } else if (S.mode === "ride") {
        if (S.way.length) follow(1.35, 2.1);
        else { step(0); const a = typeof S.face === "function" ? S.face() : S.face; if (a === undefined || a === null || steer(a, dt, 2) < .05) { const d = S.done; S.done = null; d?.(); } }
      }

      if (mopping && mirror && !onRug(p.x, p.z) && (S.wetT += dt) > .07) {
        S.wetT = 0;
        mirror.wet(p.x - Math.sin(S.h) * .16, p.z - Math.cos(S.h) * .16, .34, .18);
      }

      let dustDirty = false;
      for (const d of dust) {
        if (!d.alive) {
          if ((d.wait -= dt) <= 0 && !o.still) { spawnDust(d); dustDirty = true; }
          continue;
        }
        const dist = Math.hypot(d.x - p.x, d.z - p.z);
        if (busy && !o.still && (d.suck > 0 || dist < .48)) {
          d.suck = Math.min(1, d.suck + dt * 3.8);
          d.x += (p.x - d.x) * clamp(dt * 9, 0, 1);
          d.z += (p.z - d.z) * clamp(dt * 9, 0, 1);
          dustDirty = true;
          if (d.suck >= 1) {
            d.alive = false;
            d.wait = 24 + Math.random() * 28;
            S.dustCount++;
            if (S.mode === "clean" && d.s > 1.2 && S.spotT <= 0) { S.mode = "spot"; S.spotT = .55; }
          }
        }
      }
      if (dustDirty) syncDust();

      S.bump = Math.max(0, S.bump - dt * 5);
      S.beep = Math.max(0, (S.beep || 0) - dt * 2);
      S.tilt += (clamp(-S.turn * .02, -.05, .05) - S.tilt) * (1 - Math.exp(-dt * 8));
      g.rotation.y = S.h;
      body.rotation.set(S.bump * .03, 0, S.tilt);
      body.position.y = busy && !o.still ? Math.sin(T * 60) * .0012 : S.mode === "wash" ? Math.sin(T * 36) * .001 : 0;
      brush.rotation.y -= (busy ? 18 : S.mode === "wash" ? 12 : 0) * dt;
      mopGlow.material.opacity = mopping ? .16 + .05 * Math.sin(T * 4) : 0;

      const washAct = S.mode === "wash" ? 1 : mopping ? .2 : 0;
      cleanMat.uniforms.uT.value = chemMat.uniforms.uT.value = dirtyMat.uniforms.uT.value = T;
      cleanMat.uniforms.uLevel.value = S.tankWater;
      cleanMat.uniforms.uActive.value = washAct;
      chemMat.uniforms.uActive.value = washAct * .85;
      dirtyMat.uniforms.uLevel.value = S.dirtyWater;
      dirtyMat.uniforms.uActive.value = washAct * .9;
      bayLight.intensity = (S.mode === "wash" ? .85 + .25 * Math.sin(T * 7) : .42) * (1 - (o.dark || 0) * .75);

      const pulse = S.mode === "dock" ? .35 + .65 * (.5 + .5 * Math.sin(T * 1.6)) : S.mode === "wash" ? .5 + .5 * Math.sin(T * 5) : 1, red = S.beep > 0 && T % .3 < .15;
      if (red) ring.material.color.setRGB(1.6, .3, .2).multiplyScalar(1.3);
      else if (S.mode === "wash") ring.material.color.setRGB(.22, .82, 1.5).multiplyScalar(1.2 * pulse);
      else if (S.mode === "spot") ring.material.color.setRGB(.25, 1.35, .95).multiplyScalar(1.2);
      else ring.material.color.setRGB(.84, 1, .24).multiplyScalar(1.3 * pulse);
      bar.material.color.copy(ring.material.color).multiplyScalar(.8);
      if (S.mode === "wash") led.material.color.setRGB(.22, .85, 1.5).multiplyScalar(1.4 * pulse);
      else led.material.color.setRGB(.84, 1, .24).multiplyScalar(S.mode === "dock" ? 1.4 * pulse : .5);
      Object.assign(prims[0], { x: p.x, z: p.z, yaw: Math.asin(Math.sin(S.h)) });
    },
    dispose() { ghost.dispose(); dustGeo.dispose(); dustMat.dispose(); cleanMat.dispose(); chemMat.dispose(); dirtyMat.dispose(); glassMat.dispose(); },
  };
}
