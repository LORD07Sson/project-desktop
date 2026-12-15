import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { lit, mesh, bake, dice, canvas, tex } from "./night-kit.js";
import { catHat } from "./night-season.js";

const SIZE = 56;
const CELLS = 11;
const FULL = 36;
const PETS = "project_night_pets";
const CX = 7.98;

let strandData = null;
function strands() {
  if (!strandData) {
    const { rnd } = dice(3131), pts = Array.from({ length: CELLS ** 3 }, () => [rnd(), rnd(), rnd(), .55 + rnd() * .45, rnd()]), k = SIZE / CELLS, wrap = v => (v + CELLS) % CELLS;
    strandData = new Uint8Array(SIZE ** 3 * 2);
    for (let z = 0, at = 0; z < SIZE; z++) for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++, at += 2) {
      const px = x / k, py = y / k, pz = z / k, cx = Math.floor(px), cy = Math.floor(py), cz = Math.floor(pz);
      let top = 0, tone = 0;
      for (let c = -1; c < 2; c++) for (let b = -1; b < 2; b++) for (let a = -1; a < 2; a++) {
        const q = pts[(wrap(cz + c) * CELLS + wrap(cy + b)) * CELLS + wrap(cx + a)];
        const h = q[3] * (1 - Math.hypot(cx + a + q[0] - px, cy + b + q[1] - py, cz + c + q[2] - pz) / .74);
        if (h > top) { top = h; tone = q[4]; }
      }
      strandData[at] = top * 255;
      strandData[at + 1] = tone * 255;
    }
  }
  const t = new THREE.Data3DTexture(strandData, SIZE, SIZE, SIZE);
  t.format = THREE.RGFormat;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.generateMipmaps = true;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

const FUR_VS = `
attribute vec2 aFur; uniform vec3 uHand; uniform float uPress,uBreeze,uLayers; varying float vH,vPale,vLong; varying vec3 vRoot;
void main() {
  vH=(float(gl_InstanceID)+.35)/uLayers; vRoot=position; vPale=aFur.y; vLong=smoothstep(.004,.03,aFur.x);`;
const FUR_MOVE = `
#include <begin_vertex>
{
  float l=aFur.x*vH; vec3 d=position-uHand; float k=uPress*exp(-dot(d,d)/.022); vec3 away=normalize(d-normal*dot(d,normal)+1e-4);
  vec3 curl=sin(position.yzx*vec3(19.,23.,17.)+vec3(0.,uBreeze,1.7)); curl-=normal*dot(curl,normal);
  transformed+=normal*(.0045+l*(1.-k*.62))+(vec3(0.,-.62,.1)+curl*.34)*l*vH*(1.-k)+away*l*k*1.05;
}`;
const FUR_HEAD = "varying float vH,vPale,vLong; varying vec3 vRoot; uniform mediump sampler3D tStrand; uniform vec3 uRim;";
const FUR_COLOR = `
#include <color_fragment>
{
  vec2 b=texture(tStrand,vRoot*5.7+.37).rg, a=texture(tStrand,vRoot*16.).rg; float far=smoothstep(.0035,.009,length(fwidth(vRoot)));
  vec2 s=vec2(mix(a.r*(.74+.6*b.r),b.r,far),mix(a.g,b.g,.6)); float w=.06+vH*.05; diffuseColor.a=vH<.04?1.:smoothstep(vH-w,vH+w,s.r*1.1);
  float pale=smoothstep(.3,.62,vPale+(b.g-.5)*.34*vLong), deep=clamp(mix(.82,vH,vLong),.01,1.), tip=pow(deep,1.15);
  vec3 dark=mix(vec3(.012,.012,.022),vec3(.128,.132,.215),tip), light=mix(vec3(.17,.14,.15),vec3(.8,.76,.75),pow(deep,.7));
  diffuseColor.rgb=mix(dark,light,pale)*(.76+.46*s.g);
}`;
const FUR_GLOW = `
#include <aomap_fragment>
{ float f=pow(1.-clamp(dot(normalize(vNormal),normalize(vViewPosition)),0.,1.),2.2); float g=mix(.85,vH,vLong); reflectedLight.indirectDiffuse*=mix(.45,1.15,g); reflectedLight.directDiffuse*=mix(.4,1.1,g); reflectedLight.indirectDiffuse+=uRim*f*vH*(diffuseColor.rgb+.03); }`;

const EYE_VS = "varying vec3 vN,vV;void main(){vec4 p=modelViewMatrix*vec4(position,1.);vN=normalize(position);vV=normalize(-p.xyz);gl_Position=projectionMatrix*p;}";
const EYE_FS = `
uniform vec2 uLook; uniform float uPupil,uOpen,uJoy,uGlow; varying vec3 vN,vV;
float h(float n){return fract(sin(n*91.7)*4375.5);}
void main(){
  vec3 n=normalize(vN); vec2 p=n.xy-uLook*.3; float r=length(p)/.86, a=atan(p.y,p.x);
  float fib=mix(h(floor(a*26.)),h(floor(a*26.)+1.),fract(a*26.));
  vec3 iris=mix(vec3(1.,1.,.4),vec3(.34,.9,.08),smoothstep(.14,.74,r)); iris=mix(iris,vec3(.01,.028,.006),smoothstep(.68,.94,r))*(.76+.38*fib);
  float slit=length(vec2(p.x/max(uPupil,.04),p.y/.62)); vec3 c=mix(vec3(.004,.003,.006),iris,smoothstep(.88,1.06,slit));
  c+=vec3(1.)*smoothstep(.21,.14,length(n.xy-vec2(-.28,.36)))+vec3(.5)*smoothstep(.09,.04,length(n.xy-vec2(.27,-.27)));
  float seam=mix(-.14+n.x*n.x*.4,.2-n.x*n.x*.8,uJoy), lid=mix(seam,1.1-n.x*n.x*.22,uOpen), low=mix(seam,-1.1,uOpen), shut=max(smoothstep(lid-.03,lid+.02,n.y),smoothstep(low+.03,low-.02,n.y));
  shut=max(shut,smoothstep(.2,.08,uOpen)); float line=smoothstep(.1,.055,abs(n.y-seam))*smoothstep(.45,.1,uOpen)*smoothstep(.9,.74,abs(n.x));
  vec3 skin=mix(vec3(.022,.018,.024),vec3(.07,.057,.07),pow(max(n.z,0.),1.4))*(.88+.24*h(floor(n.x*34.)+floor(n.y*9.)*7.)); c=mix(c*uGlow,mix(skin,vec3(.003,.002,.005),line),shut);
  gl_FragColor=vec4(c,1.);
}`;

export function heart() {
  const [c, x] = canvas(64, 64), rows = ["01100110", "11111111", "11111111", "11111111", "01111110", "00111100", "00011000"];
  x.fillStyle = "#fff";
  rows.forEach((r, j) => [...r].forEach((v, i) => { if (+v) x.fillRect(i * 8, 4 + j * 8, 8, 8); }));
  return tex(c);
}

export function cat(ctx, parent) {
  const { kit } = ctx, root = new THREE.Group(), coat = { shell: ["#17131e", .8], accent: ["#a8566c", .8], button: ["#f08a9c", .42], black: ["#0c090f", .6] };
  const strand = strands(), furs = [], hits = [], shared = { tStrand: { value: strand }, uBreeze: { value: 0 }, uLayers: { value: FULL }, uRim: { value: new THREE.Color(.5, .3, .6) } };
  const grow = (geo, part, into) => {
    const own = { uHand: { value: new THREE.Vector3(9, 9, 9) }, uPress: { value: 0 } }, m = lit({ roughness: .82, alphaTest: .5, alphaToCoverage: true }), base = m.onBeforeCompile;
    m.onBeforeCompile = s => {
      base(s);
      Object.assign(s.uniforms, shared, own);
      s.vertexShader = s.vertexShader.replace("void main() {", FUR_VS).replace("#include <begin_vertex>", FUR_MOVE);
      s.fragmentShader = s.fragmentShader.replace("void main() {", `${FUR_HEAD}\nvoid main() {`).replace("#include <color_fragment>", FUR_COLOR).replace("#include <aomap_fragment>", FUR_GLOW);
    };
    m.customProgramCacheKey = () => "night-fur";
    const f = new THREE.InstancedMesh(geo, m, FULL), one = new THREE.Matrix4();
    for (let i = 0; i < FULL; i++) f.setMatrixAt(i, one);
    f.frustumCulled = false;
    f.layers.set(1);
    f.userData.keep = true;
    into.add(f);
    furs.push({ f, part, own, hand: 0 });
    if (!part) return;
    const hit = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ visible: false }));
    hit.userData.part = { id: part };
    hit.userData.keep = true;
    hit.layers.set(1);
    into.add(hit);
    hits.push(hit);
  };
  const body = kit.make("cat_body", coat), torso = new THREE.Group(), head = new THREE.Group(), face = new THREE.Group(), tail = new THREE.Group();
  torso.add(body);
  grow(kit.geometry("fur_body"), "body", torso);
  face.add(kit.make("cat_head", coat));
  const hair = new THREE.MeshBasicMaterial({ color: "#b9b0c6" });
  for (const s of [-1, 1]) for (const k of [-1, 0, 1]) {
    const w = mesh(new THREE.CylinderGeometry(.0006, .0021, .3, 5), hair, s * .19, -.02 + k * .02, .19);
    w.rotation.set(0, s * .35, -s * (Math.PI / 2 - k * .17));
    face.add(w);
  }
  if (ctx.season === "winter") {
    const hat = new THREE.Group(), down = mergeGeometries([new THREE.TorusGeometry(.148, .045, 18, 56).rotateX(Math.PI / 2).translate(0, .02, 0), new THREE.SphereGeometry(.058, 26, 18).translate(.16, .216, 0)]);
    down.setAttribute("aFur", new THREE.BufferAttribute(Float32Array.from({ length: down.attributes.position.count * 2 }, (_, i) => i % 2 ? 1 : .04), 2));
    hat.add(kit.make("hat", { accent: ["#b3122a", .78], paper: ["#d9d2dc", .95] }));
    grow(down, null, hat);
    hat.position.set(.015, .235, -.015);
    hat.rotation.set(-.12, .2, -.2);
    hat.scale.setScalar(1.06);
    face.add(hat);
  }
  const topper = catHat(ctx);
  if (topper) face.add(topper);
  bake(face);
  head.add(face);
  grow(kit.geometry("fur_head"), "head", head);
  head.position.set(0, .87, .07);
  const eyes = [-1, 1].map(s => {
    const u = { uLook: { value: new THREE.Vector2() }, uPupil: { value: .2 }, uOpen: { value: 1 }, uJoy: { value: 0 }, uGlow: { value: 1.1 } };
    const e = new THREE.Mesh(new THREE.SphereGeometry(.0615, 40, 28), new THREE.ShaderMaterial({ uniforms: u, vertexShader: EYE_VS, fragmentShader: EYE_FS, toneMapped: false }));
    e.position.set(s * .1, .075, .139);
    e.rotation.y = s * .26;
    head.add(e);
    return u;
  });
  tail.add(kit.make("cat_tail", coat));
  grow(kit.geometry("fur_tail"), "tail", tail);
  tail.position.set(.27, .06, .3);
  root.add(torso, head, tail);
  root.position.set(CX, 6.2, .86);
  root.scale.setScalar(1.14);
  root.rotation.y = -.3;
  const rim = new THREE.PointLight("#ff9d80", 9, 3, 1.5);
  rim.position.set(-.75, 1.05, .35);
  root.add(rim);
  const box = new THREE.Mesh(new THREE.BoxGeometry(.8, 1.35, .7), new THREE.MeshBasicMaterial({ visible: false }));
  box.position.set(0, .62, .1);
  box.userData.pick = { kind: "cat" };
  box.layers.set(1);
  root.add(box);
  const puff = heart(), love = Array.from({ length: 7 }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: puff, color: "#ff6a94", transparent: true, depthWrite: false, toneMapped: false }));
    s.visible = false;
    s.layers.set(1);
    root.add(s);
    return { s, t: 9, x: 0, z: 0 };
  });
  parent.add(root);
  const v = new THREE.Vector3();
  let blink = 3, wide = 0, lid = 1, joy = 0, purrAt = 0, loveAt = 0, upset = 0, lean = 0, held = null, strokes = +(window.localStorage.getItem(PETS) || 0), path = 0;
  return {
    root, rim, hits, at: new THREE.Vector3(CX, 6.92, .95),
    rimColor(rgb, power) { shared.uRim.value.setRGB(rgb[0] * .2 + .22, rgb[1] * .2 + .14, rgb[2] * .2 + .28).multiplyScalar(Math.max(.35, power)); },
    prims: [{ x: CX, y: 6.52, z: .86, kind: 1, hx: .37, color: [.05, .04, .06] }, { x: CX - .02, y: 7.26, z: .93, kind: 1, hx: .28, color: [.05, .04, .06] }],
    get joy() { return joy; },
    get upset() { return upset; },
    get strokes() { return strokes; },
    poke() { wide = 1; },
    comfort(dt) { joy = Math.min(.5, joy + dt * .5); },
    touch(hit) { held = hit; },
    pet(hit, way) {
      held = hit;
      if (hit.object.userData.part.id === "tail") { upset = Math.min(1, upset + way * 2.6); return; }
      upset = Math.max(0, upset - way * 3);
      joy = Math.min(1, joy + way * .9);
      path += way;
      if (path < .6) return;
      path = 0;
      strokes++;
      try { window.localStorage.setItem(PETS, strokes); } catch (_) { }
    },
    release() { held = null; },
    tick(T, dt, mx, my, over, sleepy, close, sfx) {
      blink -= dt;
      if (blink < -.18) blink = Math.random() < .2 ? .22 + Math.random() * .12 : 2 + Math.random() * 4;
      wide = Math.max(0, wide - dt * .8);
      joy = Math.max(0, joy - dt * (held ? .05 : .16));
      upset = Math.max(0, upset - dt * .4);
      const k = 1 - Math.exp(-dt * 7), happy = joy > .12 && upset < .3, part = held?.object.userData.part.id;
      const tx = sleepy ? -.2 : Math.max(-1, Math.min(1, close ? (mx - .22) * 2.6 : (mx - .38) * 1.8)), ty = sleepy ? 1 : Math.max(-1, Math.min(1, close ? my * 1.5 : (my + .28) * 2));
      const blinkShut = blink < 0 ? (blink > -.06 ? -blink / .06 : blink > -.09 ? 1 : 1 - (-blink - .09) / .09) : 0;
      const open = upset > .35 ? .62 : happy ? Math.max(.0, .5 - joy * 1.3) : sleepy ? .05 : Math.max(.04, 1 - blinkShut);
      lid += (open - lid) * (sleepy ? k * .3 : 1 - Math.exp(-dt * (happy ? 7 : 40)));
      lean += (((happy && part === "head") ? Math.sign(tx || 1) * .2 : 0) - lean) * k;
      head.rotation.y += (tx * (happy ? .22 : .5) - head.rotation.y) * k;
      head.rotation.x += (ty * (sleepy ? .45 : .26) - joy * .16 - head.rotation.x) * k * (sleepy ? .3 : 1);
      head.rotation.z += ((over ? .18 : 0) + lean + Math.sin(T * .7) * .03 - head.rotation.z) * k;
      eyes.forEach(u => {
        u.uOpen.value = lid;
        u.uJoy.value = happy ? 1 : 0;
        u.uLook.value.set(tx * .6, -ty * .35);
        u.uPupil.value += ((upset > .35 ? .09 : .2 + (close ? .24 : over ? .13 : 0) + wide * .25) - u.uPupil.value) * k;
      });
      const buzz = happy ? Math.sin(T * 150) * .0012 * joy : 0;
      root.position.x = CX + buzz;
      tail.rotation.z = Math.sin(T * (sleepy ? .6 : upset > .3 ? 7 : 1.5)) * (.14 + upset * .22) + wide * Math.sin(T * 22) * .2;
      tail.rotation.x = upset * -.18;
      torso.scale.set(1, 1 + Math.sin(T * (happy ? 2.6 : 1.8)) * .009, 1);
      shared.uBreeze.value = T * .9;
      shared.uLayers.value = close ? FULL : 18;
      furs.forEach(a => {
        const on = held && part === a.part;
        if (on) a.own.uHand.value.copy(a.f.worldToLocal(v.copy(held.point)));
        a.hand += ((on ? 1 : 0) - a.hand) * (1 - Math.exp(-dt * (on ? 16 : 5)));
        a.own.uPress.value = a.hand;
        a.f.count = shared.uLayers.value;
      });
      if (close && happy && T > purrAt) { purrAt = T + 1.04; sfx("purr"); }
      if (close && joy > .45 && T > loveAt) {
        loveAt = T + .42;
        const a = love.find(q => q.t > 1.6);
        if (a) Object.assign(a, { t: 0, x: (Math.random() > .5 ? 1 : -1) * (.3 + Math.random() * .16), z: .2 + Math.random() * .15 });
      }
      love.forEach(a => {
        a.t += dt;
        a.s.visible = a.t < 1.6;
        if (!a.s.visible) return;
        a.s.position.set(a.x + Math.sin(a.t * 4 + a.x * 9) * .03, .74 + a.t * .3, a.z);
        a.s.scale.setScalar(.085 * Math.min(1, a.t * 6));
        a.s.material.opacity = Math.min(1, (1.6 - a.t) * 2);
      });
    },
    dispose() { strand.dispose(); puff.dispose(); },
  };
}
