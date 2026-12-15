import * as THREE from "three";
import { lit, tagRough } from "./night-kit.js";
import { TAU, ramp } from "./night-stage.js";
import { stored, keep } from "./night-props.js";

const SPOT = [8.86, 0, 1.9], K = .94, LOW = .7, WIDE = .97, KEY = "project_night_tree";
const WARM = ["#ffb257", "#ffa440", "#ffc070", "#ff9a3c"], BRIGHT = ["#ff3b3b", "#ffb444", "#39ff88", "#4aa8ff"];
const V = (x, y, z) => new THREE.Vector3(x, y, z);

const HALO_VS = "attribute float aPhase;uniform vec3 uC[4];varying vec2 vP;varying vec3 vC;void main(){vP=position.xy;vC=uC[int(aPhase)];vec4 p=modelViewMatrix*instanceMatrix*vec4(0.,0.,0.,1.);p.xyz+=normalize(-p.xyz)*.035;p.xy+=position.xy*.17;gl_Position=projectionMatrix*p;}";
const HALO_FS = "uniform float uK;varying vec2 vP;varying vec3 vC;void main(){float r=length(vP);if(r>1.)discard;float a=exp(-r*r*7.)*(1.-r);gl_FragColor=vec4(vC*a*uK,1.);}";
const BULB_VS = "attribute float aPhase;uniform vec3 uC[4];varying vec3 vN,vV,vC;void main(){vec4 p=modelViewMatrix*instanceMatrix*vec4(position,1.);vN=normalize(normalMatrix*normal);vV=normalize(-p.xyz);vC=uC[int(aPhase)];gl_Position=projectionMatrix*p;}";
const BULB_FS = "varying vec3 vN,vV,vC;void main(){vec3 n=normalize(vN);float f=clamp(dot(n,normalize(vV)),0.,1.),k=max(vC.r,max(vC.g,vC.b));gl_FragColor=vec4(vC*(.5+.9*f*f)+vec3(min(k,1.6)*.6)*pow(f,3.)+vec3(.3)*smoothstep(.93,.985,dot(n,normalize(vec3(-.4,.6,.7))))+.012,1.);}";

const NEEDLE_VS = `
attribute vec4 aGlow; attribute float aTone; uniform float uMir,uShake,uTime,uTop; uniform mat4 uMirVP; uniform vec3 uC[4];
varying vec3 vRt,vHull,vLamp; varying float vTone;
void main() {`;
const NEEDLE_POS = `
#include <project_vertex>
vec4 nw=modelMatrix*instanceMatrix*vec4(transformed,1.); vec3 ax=modelMatrix[3].xyz, rd=nw.xyz-ax; float ny=clamp(rd.y/uTop,0.,1.);
vec3 sw=vec3(sin(uTime*9.+rd.y*2.+rd.x*3.),-.4*sin(uTime*11.+rd.x*4.),cos(uTime*8.+rd.z*3.))*uShake*(.25+ny)*length(rd.xz+.1);
mvPosition=viewMatrix*vec4(nw.xyz+sw,1.); gl_Position=projectionMatrix*mvPosition;
vec4 rp=vec4(ax.x+rd.x*.72,nw.y,ax.z+rd.z*.72,1.), rq=uMir>.5?uMirVP*rp:projectionMatrix*viewMatrix*rp; vRt=rq.xyw;
vHull=mat3(viewMatrix)*normalize(vec3(rd.x,.3*length(rd.xz)+.02,rd.z)); vTone=aTone;
vLamp=uC[0]*aGlow.x+uC[1]*aGlow.y+uC[2]*aGlow.z+uC[3]*aGlow.w;`;

const GLOSS = `
#include <emissivemap_fragment>
{
  vec3 ge=normalize(vViewPosition); float gl=1.-smoothstep(.14,.36,mRough), gf=pow(1.-clamp(dot(normal,ge),0.,1.),4.);
  vec3 gr=reflect(-ge,normal)*mat3(viewMatrix), gk=mix(vec3(.07),diffuseColor.rgb*1.3+.04,max(metalnessFactor,.25))+gf*.5;
  vec2 gp=vec2(atan(gr.x,gr.z)*1.6,gr.y*3.3), gi=floor(gp), gq=fract(gp)-.5; vec2 gh=fract(sin(vec2(dot(gi,vec2(41.3,289.1)),dot(gi,vec2(113.5,71.9))))*43758.5);
  float gd=length((gq-(gh-.5)*.6)*vec2(sqrt(max(.06,1.-gr.y*gr.y)),.45)*1.6), ga=smoothstep(.35,.9,length(fwidth(gr))*3.);
  vec3 gc=uC[int(mod(gi.x+gi.y*2.,4.))]*(smoothstep(.15,.05,gd)*2.6+exp(-gd*gd*26.)*.3), gm=(uC[0]+uC[1]+uC[2]+uC[3])*.09;
  float gw=smoothstep(.3,.22,abs(gr.x+.5))*smoothstep(.26,.18,abs(gr.y-.52))*step(0.,gr.z)*(1.-.75*smoothstep(.02,0.,abs(gr.x+.5)));
  vec3 gs=vec3(.62,.2,1.)*smoothstep(.1,.9,gr.x)*.16+vec3(1.,.3,.2)*smoothstep(.25,.95,-gr.x)*.1+vec3(.9,.95,1.)*gw*.85;
  totalEmissiveRadiance+=(mix(gc,gm,ga)+gs)*gk*gl;
  if(vRMW.z>.2&&vRMW.z<.4){
    float sx=(vOP.x+.078)/.112, sy=(vOP.y+.175)/.09, bar=floor(clamp(sx,0.,.999)*7.); vec3 b=vec3(step(mod(bar,4.),1.5),step(bar,3.5),1.-mod(bar,2.));
    b=sy<.26?vec3(.04,.05,.09)+step(5.,bar)*.5*step(bar,5.5):b*.82+.04; b*=.8+.2*sin(sy*140.)+.12*sin(uTime*13.+sy*9.);
    totalEmissiveRadiance+=b*.62*(1.-gf);
  }
}`;

const girth = (y, top) => {
  const t = Math.min(1, Math.max(0, (y - LOW) / (top - LOW)));
  return (WIDE * (1 - t) ** .94 + .035) * (.84 + .16 * ramp(0, .09, t));
};

function needles(own) {
  const m = lit({ vertexColors: true, roughness: .62, side: THREE.DoubleSide }), base = m.onBeforeCompile;
  m.onBeforeCompile = s => {
    base(s);
    Object.assign(s.uniforms, own);
    s.vertexShader = s.vertexShader.replace("void main() {", NEEDLE_VS).replace("#include <project_vertex>", NEEDLE_POS);
    s.fragmentShader = s.fragmentShader.replace("void main() {", "varying vec3 vRt,vHull,vLamp; varying float vTone;\nvoid main() {")
      .replace("#include <normal_fragment_begin>", "float faceDirection=1.; vec3 normal=normalize(vNormal); vec3 nonPerturbedNormal=normal;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb*=.22+.8*vTone;")
      .replace("vec3 gv=normalize(vNormal)*(gl_FrontFacing?1.:-1.), wn=gv*rv;", "vec3 gv=normalize(vHull); vec2 ru=clamp(vRt.xy/vRt.z*.5+.5,.002,.998);")
      .replace("RtHit h=rtFetch(wp,normalize(wn));", "RtHit h; h.d=texture2D(rtD,ru).rgb*(.08+.42*vTone); h.s=texture2D(rtS,ru).rgb*vTone*.25; h.l=texture2D(rtL,ru);")
      .replace("if(uRT>.5){", "if(uRT<.5){ reflectedLight.directDiffuse*=.55; reflectedLight.indirectDiffuse*=.55; reflectedLight.directSpecular*=.3; reflectedLight.indirectSpecular*=.3; } else {")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance+=vLamp*(diffuseColor.rgb*.95+vec3(.004,.006,.001));");
  };
  m.customProgramCacheKey = () => "night-needles";
  return m;
}

function glaze(skin, own) {
  const m = skin.clone(), base = skin.onBeforeCompile;
  m.onBeforeCompile = s => {
    base(s);
    Object.assign(s.uniforms, own);
    s.fragmentShader = s.fragmentShader.replace("void main() {", "uniform vec3 uC[4]; uniform float uTime;\nvoid main() {").replace("#include <emissivemap_fragment>", GLOSS);
  };
  m.customProgramCacheKey = () => "night-glaze";
  return m;
}

export function tree(S) {
  const { kit } = S, { bulbs, toys, gifts, top } = kit.meta("firwood"), [X, , Z] = SPOT, g = S.live(SPOT, { floor: true, s: K }, "firwood", "firwire", "basket");
  const own = { uC: { value: WARM.map(c => new THREE.Color(c)) }, uShake: { value: 0 }, uTime: { value: 0 }, uTop: { value: top }, uK: { value: .24 } };
  const warm = WARM.map(c => new THREE.Color(c)), bright = BRIGHT.map(c => new THREE.Color(c)), mat = needles(own), coat = glaze(kit.season, own), o = new THREE.Object3D(), up = V(0, 1, 0), spots = [];
  for (let i = 0; i < bulbs.length; i += 3) spots.push(V(bulbs[i], bulbs[i + 1], bulbs[i + 2]));

  const y = V(0, 0, 0), x = V(0, 0, 0), z = V(0, 0, 0), m4 = new THREE.Matrix4(), mid = V(0, 0, 0);
  for (const name of ["spray", "sprayb"]) {
    const { at } = kit.meta(name), n = at.length / 8, geo = kit.geometry(name), m = S.swarm(geo, mat, n, 1), glow = new Float32Array(n * 4), tone = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const [a, b, c, d, e, f, s, t] = at.slice(i * 8, i * 8 + 8);
      y.set(d, e, f).normalize();
      z.copy(up).addScaledVector(y, -y.y);
      if (z.lengthSq() < .01) z.set(0, 0, 1).addScaledVector(y, -y.z);
      x.crossVectors(y, z.normalize());
      m.setMatrixAt(i, m4.makeBasis(x, y, z).scale(mid.setScalar(s / 1000)).setPosition(a / 1000, b / 1000, c / 1000));
      mid.set(a, b, c).divideScalar(1000).addScaledVector(y, s / 2000);
      tone[i] = b < 950 ? Math.max(.42, t / 100) : t / 100;
      spots.forEach((p, k) => { const q = mid.distanceToSquared(p); if (q < .3) glow[i * 4 + k % 4] += Math.exp(-q / .05) * .012 / (q + .012); });
    }
    geo.setAttribute("aGlow", new THREE.InstancedBufferAttribute(glow, 4));
    geo.setAttribute("aTone", new THREE.InstancedBufferAttribute(tone, 1));
    m.layers.set(1);
    g.add(m);
  }

  const hull = new THREE.Mesh(new THREE.LatheGeometry([[.001, LOW - .04], ...Array.from({ length: 15 }, (_, i) => LOW + i / 14 * (top - LOW - .04)).map(h => [girth(h, top) * .84, h]), [.001, top]].map(p => new THREE.Vector2(...p)), 40), new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }));
  hull.onBeforeRender = tagRough;
  hull.userData.rough = 1;
  g.add(hull);

  const phase = () => new THREE.InstancedBufferAttribute(Float32Array.from(spots, (_, i) => i % 4), 1);
  const lamp = (geo, o2) => {
    const m = new THREE.InstancedMesh(geo.setAttribute("aPhase", phase()), new THREE.ShaderMaterial({ uniforms: own, toneMapped: false, ...o2 }), spots.length);
    spots.forEach((p, i) => { o.position.copy(p); o.rotation.set(0, 0, 0); o.scale.setScalar(1); o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
    m.frustumCulled = false;
    m.layers.set(1);
    g.add(m);
    return m;
  };
  lamp(new THREE.SphereGeometry(.0155, 14, 10).scale(1, 1.4, 1), { vertexShader: BULB_VS, fragmentShader: BULB_FS });
  const halo = lamp(new THREE.PlaneGeometry(2, 2), { vertexShader: HALO_VS, fragmentShader: HALO_FS, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  halo.renderOrder = 2;

  const sets = new Map();
  toys.forEach(q => {
    const id = q.n + JSON.stringify(q.paint || "");
    if (!sets.has(id)) sets.set(id, []);
    sets.get(id).push(q);
  });
  const hung = [...sets.values()].map(list => {
    const m = S.swarm(kit.geometry(list[0].n, list[0].paint), coat, list.length, .3);
    g.add(m);
    return { m, list };
  });
  const hang = (k, t) => hung.forEach(({ m, list }) => {
    list.forEach((q, i) => {
      const a = k * Math.sin(t * 6.5 + q.p[0] * 9 + q.p[1] * 5), b = k * .7 * Math.cos(t * 5.7 + q.p[2] * 8);
      o.position.set(...q.p);
      o.rotation.set(b, q.r, a, "ZXY");
      o.scale.setScalar(q.s);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    });
    m.instanceMatrix.needsUpdate = true;
  });
  hang(0, 0);

  const star = S.live([0, top + .21, 0], { in: g, s: .86 }, "xstar"), shine = S.skin("xstar", k => k === "gold", "#ff9a2e", .5, .6), aura = new THREE.Sprite(new THREE.SpriteMaterial({ map: S.dot, color: "#ffb45e", transparent: true, depthWrite: false, opacity: .34, blending: THREE.AdditiveBlending, toneMapped: false }));
  aura.scale.setScalar(1.35);
  aura.position.z = .1;
  aura.layers.set(1);
  star.add(shine.m, aura);

  const boxes = [];
  gifts.forEach((q, i) => {
    const b = S.live([X + q.p[0] * K, 0, Z + q.p[2] * K], { floor: true, ry: q.r, s: q.s * K, paint: q.paint }, q.n), s = q.s * K / 2, [w, h, d] = { gifta: [.46, .36, .4], giftb: [.34, .3, .34], giftc: [.56, .16, .38] }[q.n];
    let hop = 0;
    S.ticks.push((T, dt) => {
      if (!hop) return;
      hop = Math.max(0, hop - dt * 2.2);
      b.position.y = Math.abs(Math.sin(hop * Math.PI * 1.5)) * .13 * hop;
      b.rotation.z = Math.sin(hop * 14) * .09 * hop;
    });
    boxes.push(S.hot(`gift${i}`, b, [0, h * .62, 0, w, h * 1.3, d], sfx => { hop = 1; sfx("rustle"); }));
    S.solid(true, { x: b.position.x, y: h * s, z: b.position.z, hx: w * s * .94, hy: h * s * .94, hz: d * s * .94, yaw: q.r, color: { gifta: [.02, .16, .09], giftb: [.5, .3, .26], giftc: [.12, .05, .36] }[q.n] });
  });
  S.solid(true, { x: X, y: .25, z: Z, hx: .27, hy: .23, hz: .27, color: [.4, .22, .09] });
  for (const h of [.98, 1.62, 2.28, 2.92]) S.solid(true, { x: X, y: h * K, z: Z, kind: 1, hx: girth(h, top) * K * .6, color: [.02, .06, .03] });

  const starHit = new THREE.Mesh(new THREE.SphereGeometry(.32, 10, 8), new THREE.MeshBasicMaterial({ visible: false }));
  starHit.position.set(0, top + .24, 0);
  starHit.layers.set(1);
  starHit.userData.pick = { kind: "star" };
  g.add(starHit);

  const hit = new THREE.Mesh(new THREE.ConeGeometry(1.02, top - LOW, 14, 1, true), new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }));
  hit.position.y = (top + LOW) / 2;
  hit.layers.set(1);
  hit.userData.pick = { kind: "tree" };
  g.add(hit);

  const front = { p: { x: X, y: 1.7, z: Z + 1.12 }, u: { x: .55, y: 0, z: 0 }, v: { x: 0, y: .95, z: 0 }, c: [0, 0, 0], floor: true }, back = { p: { x: X, y: 2, z: Z - 1.02 }, u: { x: -.5, y: 0, z: 0 }, v: { x: 0, y: 1.1, z: 0 }, c: [0, 0, 0], floor: true };
  S.lamps.push(front, back);
  const l = S.bulb(g, "#ffb868", 5, 5.5, [0, 1.7, 1.35]), sum = new THREE.Color();

  let mode = stored(KEY, 0) % 4, shake = 0, t = 0, last = 0, calm = false;
  const power = k => mode === 3 ? 0 : mode === 1 ? calm ? .7 : .16 + 1.5 * Math.max(0, Math.cos((t * .42 - k / 4) * TAU)) ** 2 : mode === 2 ? 1.1 + .35 * Math.sin(t * 1.3 + (k % 2) * Math.PI) : 1.12 + .1 * Math.sin(t * .9 + k * 1.7);
  const live = [0, 1, 2, 3].map(power), tint = [0, 1, 2, 3].map(k => (mode === 2 ? bright : warm)[k].clone());
  S.ticks.push((T, dt) => {
    const real = Math.min(.1, Math.max(0, T - last)), e = 1 - Math.exp(-real * 6);
    last = T;
    t += dt;
    calm = !dt;
    sum.setRGB(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      live[k] += (power(k) - live[k]) * e;
      tint[k].lerp((mode === 2 ? bright : warm)[k], e);
      own.uC.value[k].copy(tint[k]).multiplyScalar(live[k] * 1.5);
      sum.add(own.uC.value[k]);
    }
    front.c = [sum.r, sum.g, sum.b];
    back.c = [sum.r * 1.1, sum.g * 1.1, sum.b * 1.1];
    l.color.copy(sum);
    l.intensity = 1.1;
    shine.u.uK.value = .42 + .08 * Math.sin(t * 1.7);
    aura.material.opacity = .3 + .06 * Math.sin(t * 1.7);
    own.uTime.value = t;
    if (!shake) return;
    shake = shake < .004 ? 0 : shake * Math.exp(-dt * 1.9);
    own.uShake.value = shake * .045;
    hang(shake * .3, t);
  });
  return {
    at: V(X, 2.02 * K, Z), hits: [...boxes, starHit, hit], starHits: [starHit],
    next() { mode = (mode + 1) % 4; keep(KEY, mode); },
    touch() { shake = 1; },
  };
}
