import * as THREE from "three";

const picture = async src => {
  if (!src) return null;
  const i = new window.Image();
  i.src = src;
  await i.decode();
  return i;
};

const stock = new Map();
export function castFile(name, url, pics) {
  if (!stock.has(name)) stock.set(name, Promise.all([
    fetch(url).then(r => { if (!r.ok) throw new Error(name); return r.arrayBuffer(); }),
    Promise.all(Object.entries(pics).map(async ([k, v]) => [k, await Promise.all(v.map(picture))])),
  ]).then(([raw, list]) => ({ ...unpack(raw), pics: Object.fromEntries(list) })).catch(e => { stock.delete(name); throw e; }));
  return stock.get(name);
}

export async function wearFile(url, pics) {
  const [raw, list] = await Promise.all([fetch(url).then(r => { if (!r.ok) throw new Error(url); return r.arrayBuffer(); }), Promise.all(pics.map(picture))]);
  const file = open(raw);
  return { meshes: shapes(file), pics: list, hang: file.head.hang || [] };
}

export async function clipFile(url) {
  const raw = await fetch(url).then(r => { if (!r.ok) throw new Error(url); return r.arrayBuffer(); });
  const { head, take } = open(raw), bones = head.bones;
  return Object.fromEntries(head.clips.map(h => {
    const N = h.n, fps = h.fps || head.fps, times = Float32Array.from({ length: N }, (_, i) => i / fps);
    return [h.name, {
      loop: h.loop, n: N, length: times[N - 1], fps,
      q0: Float32Array.from(take(Int16Array, h.q0, bones * 4), x => x / 32767), p0: take(Float32Array, h.p0, bones * 3),
      r: h.r, m: h.m, b: h.b, ms: h.ms, ku: h.ku.map(i => head.keys[i]),
      q: take(Int16Array, h.q, h.r.length * 4 * N), p: take(Int16Array, h.p, h.m.length * 3 * N), sc: take(Int16Array, h.sc, h.b.length * 3 * N), k: take(Uint8Array, h.k, h.ku.length * N),
      cam: h.cam === undefined ? null : take(Float32Array, h.cam, N * h.cw), cw: h.cw,
    }];
  }));
}

function open(raw) {
  const n = new DataView(raw).getUint32(0, true), head = JSON.parse(new window.TextDecoder().decode(new Uint8Array(raw, 4, n))), from = 4 + n;
  return { head, take: (T, at, k) => new T(raw.slice(from + at, from + at + k * T.BYTES_PER_ELEMENT)) };
}

function shapes({ head, take }) {
  const weave = (a, v, k, f) => { const o = new Float32Array(v * k); for (let c = 0; c < k; c++) for (let i = 0; i < v; i++) o[i * k + c] = f(a[c * v + i], c); return o; };
  return head.meshes.map(h => {
    const g = new THREE.BufferGeometry(), set = (name, a, k, norm) => g.setAttribute(name, new THREE.BufferAttribute(a, k, norm)), v = h.v;
    const bytes = (at, k) => { const a = take(Uint8Array, at, v * k), o = new Uint8Array(v * k); for (let c = 0; c < k; c++) for (let i = 0; i < v; i++) o[i * k + c] = a[c * v + i]; return o; };
    set("position", weave(take(Int16Array, h.p, v * 3), v, 3, (x, c) => x / 32767 * h.s + h.c[c]), 3);
    set("uv", weave(take(Uint16Array, h.u, v * 2), v, 2, (x, c) => h.u0[c] + x / 65535 * (h.u1[c] - h.u0[c])), 2);
    set("normal", weave(take(Int8Array, h.n, v * 3), v, 3, x => x / 127), 3);
    set("aSoft", weave(take(Int8Array, h.o, v * 3), v, 3, x => x / 127), 3);
    set("aTint", bytes(h.t, 4), 4, true);
    set("skinIndex", bytes(h.j, 4), 4);
    set("skinWeight", bytes(h.w, 4), 4, true);
    g.setIndex(new THREE.BufferAttribute(take(h.wide ? Uint32Array : Uint16Array, h.x, h.i), 1));
    if (h.keys) {
      const all = take(Int16Array, h.k, v * 3 * h.keys.length);
      g.morphTargetsRelative = true;
      g.morphAttributes.position = h.keys.map((k, i) => { const a = new THREE.BufferAttribute(weave(all.subarray(i * v * 3, (i + 1) * v * 3), v, 3, x => x / 32767 * h.ks), 3); a.name = k; return a; });
    }
    return { g, groups: h.groups, keys: h.keys || [] };
  });
}

function unpack(raw) {
  const file = open(raw), { head, take } = file, meshes = shapes(file);
  const rest = take(Float32Array, head.rest, head.bones.length * 12), inverse = head.bones.map((_, i) => {
    const r = rest.subarray(i * 12, i * 12 + 12);
    return new THREE.Matrix4().set(...r, 0, 0, 0, 1).invert();
  });
  const bones = head.bones.length, clips = Object.fromEntries(head.clips.map(h => {
    const N = h.n, times = Float32Array.from({ length: N }, (_, i) => i / head.fps);
    return [h.name, {
      loop: h.loop, n: N, length: times[N - 1], fps: head.fps,
      q0: Float32Array.from(take(Int16Array, h.q0, bones * 4), x => x / 32767), p0: take(Float32Array, h.p0, bones * 3),
      r: h.r, m: h.m, b: h.b, ms: h.ms, ku: h.ku.map(i => head.keys[i]),
      q: take(Int16Array, h.q, h.r.length * 4 * N), p: take(Int16Array, h.p, h.m.length * 3 * N), sc: take(Int16Array, h.sc, h.b.length * 3 * N), k: take(Uint8Array, h.k, h.ku.length * N),
      cam: h.cam === undefined ? null : take(Float32Array, h.cam, N * h.cw), cw: h.cw,
    }];
  }));
  return { meshes, bones: head.bones, inverse, clips };
}

const SKIN_VS = `
#include <common>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
attribute vec3 aSoft; attribute vec4 aTint; uniform float uFace,uSize; varying vec3 vN,vP,vW; varying vec4 vTint; varying vec2 vUv;
void main(){
  #include <morphinstance_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  vec3 objectNormal=normal;
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <skinning_vertex>
  vTint=aTint*2.008; vUv=uv; vec4 w=modelMatrix*vec4(transformed,1.), p=viewMatrix*w; vW=w.xyz; vP=-p.xyz; vN=normalMatrix*objectNormal; gl_Position=projectionMatrix*p;
  if(uFace>.5&&((vTint.r-vTint.g>.05&&vTint.r<.9&&vTint.a<.1)||(vTint.a>.15&&vTint.a<.35))){ vec4 q=projectionMatrix*vec4(p.xyz*(1.+.008*uSize/length(p.xyz)),1.); gl_Position.z=q.z/q.w*gl_Position.w; }
}`;
const SKIN_FS = `
varying vec3 vN,vP,vW; varying vec4 vTint; varying vec2 vUv;
uniform sampler2D map,tRelief,tMatter; uniform highp sampler2D tShadow; uniform mat4 uShadowM; uniform vec4 uCheek; uniform vec3 uKey,uLit,uTone,uGlowL,uGlowR,uFlash,uTorchP,uTorchD,uTorchC,uFill;
uniform vec3 uHead; uniform float uBlush,uWeave,uFace,uRelief,uHas,uSoft,uSize;
vec3 tBend(vec3 n, vec3 p, vec2 uv, vec2 m){ vec3 a=dFdx(p), b=dFdy(p); vec2 c=dFdx(uv), d=dFdy(uv); vec3 q=cross(b,n), r=cross(n,a); vec3 t=q*c.x+r*d.x, s=q*c.y+r*d.y; float k=inversesqrt(max(max(dot(t,t),dot(s,s)),1e-12)); return normalize(n+(t*m.x-s*m.y)*k); }
vec3 tFilm(vec3 y){
  const mat3 a=mat3(.59719,.07600,.02840,.35458,.90834,.13383,.04823,.01566,.83777), b=mat3(1.60475,-.10208,-.00327,-.53108,1.10813,-.07276,-.07367,-.00605,1.07602);
  y=mix(y,.5+.26*(1.-exp((.5-y)/.26)),step(.5,y)); y=clamp(inverse(b)*y,0.,.78); vec3 p=1.-.983729*y, q=.0245786-.4329510*y, r=-.000090537-.238081*y;
  return max(inverse(a)*((-q+sqrt(max(q*q-4.*p*r,0.)))/(2.*p)),0.)*.6/1.15;
}
float tCast(vec3 w, vec3 n, float bias, float push){
  if(uSoft<=0.) return 1.; vec4 c=uShadowM*vec4(w+n*bias*uSize,1.); vec3 q=c.xyz*.5+.5; if(any(lessThan(q.xy,vec2(.002)))||any(greaterThan(q.xy,vec2(.998)))) return 1.;
  vec2 sz=vec2(textureSize(tShadow,0)), u=q.xy*sz-.5, f=fract(u); ivec2 b=ivec2(floor(u)); float s=0., z=q.z-.0012-push*uSize/11.9;
  for(int y=-2;y<=2;y++) for(int x=-2;x<=2;x++){ float wx=x==-2?1.-f.x:x==2?f.x:1., wy=y==-2?1.-f.y:y==2?f.y:1.; s+=wx*wy*step(z,texelFetch(tShadow,b+ivec2(x,y),0).r); }
  return smoothstep(.25,.68,s/16.);
}
void main(){
  vec3 tb=texture2D(map,vUv).rgb, tMat=uHas>0.?texture2D(tMatter,vUv).rgb:vec3(0.), tv=normalize(vP), gn=normalize(vN)*(gl_FrontFacing?1.:-1.), tn=gn; float crease=0.;
  if(uRelief>0.){ vec3 tr=texture2D(tRelief,vUv).rgb; tn=tBend(gn,-vP,vUv,(tr.rg*2.-1.)*uRelief*1.18); crease=(min(tr.b*2.,1.)-1.)*.5; }
  mat3 rv=mat3(viewMatrix); vec3 key=normalize(rv*uKey), wn=gn*rv;
  float wet=uFace*smoothstep(.7,.9,vTint.a), fold=uFace>.5?1.:vTint.r, deep=smoothstep(.95,.35,fold), hair=step(.25,vTint.a)*(1.-uFace);
  if(uFace>.5) tb*=vTint.rgb*mix(vec3(1.),vec3(1.06,.84,.86),wet);
  tb*=1.+crease*.26*(1.-uFace);
  float nk=dot(tn,key), shd=tCast(vW,wn,mix(.011,.022,uFace),mix(.012,.028,uFace));
  float half_=nk*.5+.5+crease, cel=uFace>.5?smoothstep(-.62,-.5,dot(normalize(mix(wn,normalize(vW-uHead),.94)),uKey)):smoothstep(.43,.49,half_); cel=min(cel,mix(shd,shd*.8+.2,uFace));
  vec2 th=vUv*uWeave; float fine=1.-smoothstep(.22,.6,max(length(fwidth(th)),1e-4)), cloth=tMat.b*(1.-hair)*(1.-uFace)*step(1.,uWeave);
  float knit=(.5+.5*sin((th.x+th.y)*6.2831))*(.6+.4*sin((th.x-th.y)*6.2831)); tb*=1.+(knit-.36)*.28*cloth*fine;
  float tm=tMat.r*(1.-uFace);
  vec3 low=uTone*mix(1.,.8,deep), c=tb*uLit*mix(low,vec3(1.06),cel*(1.-deep*.62));
  float sss=4.*cel*(1.-cel)*(1.-tm)*(1.-hair);
  c+=tb*vec3(1.,.42,.28)*uLit*sss*mix(.09,.19,uFace);
  c+=tb*uFill*(.35+.65*smoothstep(-.2,.9,tn.y*.4+tn.z*.6));
  float ny=dot(reflect(-tv,tn),vec3(0.,1.,0.)), nx=dot(reflect(-tv,tn),vec3(1.,0.,0.));
  vec3 steel=tb*uLit*(.54+1.06*smoothstep(-.1,.75,ny)+.96*smoothstep(.64,.71,ny)*smoothstep(.94,.8,ny))*mix(.64,1.,cel)+(uGlowL*smoothstep(.18,.8,-nx)+uGlowR*smoothstep(.18,.8,nx))*(.18+tb*.58);
  c=mix(c,steel*mix(1.,.58,deep),tm*.86);
  c+=tb*uLit*smoothstep(.54,.98,half_)*(1.-deep)*cloth*cel*.16;
  float edge=1.-clamp(dot(tn,tv),0.,1.), left=smoothstep(.04,.72,-tn.x), right=smoothstep(.04,.72,tn.x), band=smoothstep(.44,.74,edge)*(1.-uFace*.55);
  c+=cloth*pow(edge,2.1)*(uLit*.16+uFill*.36)*(1.-deep*.48);
  c+=(tb*.82+.075)*(uGlowL*left+uGlowR*right)*band;
  c+=hair*pow(edge,2.8)*(uLit*.12+(uGlowL*left+uGlowR*right)*.28)*(1.-deep*.4);
  float hl=dot(tn,normalize(key+tv));
  float strand=.78+.14*sin(vUv.x*260.+vUv.y*38.)+.08*sin(vUv.x*520.-vUv.y*19.);
  float ring=smoothstep(.47,.57,hl)*smoothstep(.76,.62,hl)*1.15+smoothstep(.58,.74,hl)*.42;
  c+=tMat.g*(hair>.5?ring*strand:smoothstep(.86,.93,hl)*.52)*uLit*mix(.48,1.,cel)*.82;
  c+=hair*tMat.g*smoothstep(.34,.74,hl)*strand*(uGlowL*left+uGlowR*right)*.38;
  c+=tm*(pow(max(hl,0.),36.)*.68+pow(edge,3.)*.22)*uLit*mix(.42,1.,cel);
  float iris=uFace*(1.-wet)*smoothstep(.12,.28,tb.r-max(tb.g,tb.b))*smoothstep(.16,.38,tb.r);
  float glint=smoothstep(.955,.99,hl);
  c+=tb*vec3(1.12,.22,.28)*iris*(.28+.24*pow(edge,1.4)+smoothstep(.25,.75,-tn.y)*.2);
  c+=iris*glint*uLit*.42;
  c+=wet*(smoothstep(.94,.985,hl)*.32+smoothstep(.78,.92,hl)*.08)*uLit;
  if(uFace>.5&&uBlush>0.){ vec2 b1=(vUv-uCheek.xy)/vec2(.066,.04), b2=(vUv-uCheek.zw)/vec2(.066,.04); float b=exp(-dot(b1,b1))+exp(-dot(b2,b2)), ln=smoothstep(.62,.8,sin((vUv.x+vUv.y*.42)*420.))*smoothstep(.35,.7,b); c=mix(c,vec3(.95,.3,.3)*uLit,clamp(b*.4*uBlush+ln*.28*uBlush,0.,.75)*step(wet,.1)); }
  vec3 tl=uTorchP-vW; float td=length(tl); tl/=td; c+=tb*uTorchC*smoothstep(.965,.99,dot(-tl,uTorchD))*(.18+.82*smoothstep(-.05,.1,dot(wn,tl)));
  c+=(tb+.06)*uFlash*(.35+band);
  gl_FragColor=vec4(tFilm(c*(1.-smoothstep(.5,1.6,max(c.r,max(c.g,c.b)))*.35)),1.);
}`;
const INK_FS = "uniform vec3 uLine; uniform float uDim; void main(){ gl_FragColor=vec4(uLine*uDim,1.); }";

export class Actor {
  constructor(file, look) {
    this.file = file;
    this.root = new THREE.Group();
    const color = (r, g, b) => ({ value: new THREE.Color(r, g, b) }), vec = () => ({ value: new THREE.Vector3() });
    this.u = {
      uKey: { value: new THREE.Vector3(-.45, .62, .75).normalize() }, uLit: color(1, 1, 1), uFill: color(0, 0, 0), uTone: color(...look.tone), uGlowL: color(0, 0, 0), uGlowR: color(0, 0, 0), uFlash: color(0, 0, 0), uTorchP: vec(), uTorchD: vec(), uHead: vec(), uTorchC: color(0, 0, 0),
      uBlush: { value: 0 }, uCheek: { value: new THREE.Vector4(...look.cheek) }, uInk: { value: look.ink }, uDim: { value: 1 }, uLine: color(...look.line), tShadow: { value: null }, uShadowM: { value: new THREE.Matrix4() }, uSoft: { value: 0 }, uSize: { value: 1 },
    };
    this.texs = [];
    const bones = file.bones.map(([name, p]) => { const b = new THREE.Bone(); b.name = name; b.userData.up = p; return b; });
    bones.forEach(b => { (b.userData.up < 0 ? this.root : bones[b.userData.up]).add(b); });
    this.bones = bones;
    this.by = Object.fromEntries(bones.map((b, i) => [b.name, i]));
    this.hung = (file.hang || []).map(h => {
      const bone = new THREE.Bone(), at = new THREE.Vector3(...h.at), dir = new THREE.Vector3(...h.to).sub(at), len = dir.length();
      this.root.add(bone);
      return { bone, at, dir: dir.normalize(), len, hand: bones[this.by[h.bone]], inverse: file.inverse[this.by[h.bone]], pivot: new THREE.Vector3(), bob: new THREE.Vector3(), v: new THREE.Vector3(), home: null, on: false };
    });
    this.skeleton = new THREE.Skeleton([...bones, ...this.hung.map(h => h.bone)], [...file.inverse, ...this.hung.map(h => new THREE.Matrix4().makeTranslation(-h.at.x, -h.at.y, -h.at.z))]);
    this.mats = Object.fromEntries(Object.entries(file.pics).map(([k, [a, b, c]]) => [k, this.toon(a, b, c, look.parts?.[k] || {})]));
    this.ink = new THREE.ShaderMaterial({ side: THREE.BackSide, uniforms: this.u, fragmentShader: INK_FS, vertexShader: `
      #include <common>
      #include <morphtarget_pars_vertex>
      #include <skinning_pars_vertex>
      attribute vec3 aSoft; attribute vec4 aTint; uniform float uInk;
      void main(){
        #include <morphinstance_vertex>
        #include <begin_vertex>
        #include <morphtarget_vertex>
        vec3 objectNormal=aSoft;
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <skinning_vertex>
        vec4 p=modelViewMatrix*vec4(transformed,1.); vec3 n=normalize(normalMatrix*objectNormal); float s=length(modelMatrix[1].xyz);
        p.xyz+=n*min(uInk*s,-p.z*.00088)*(1.-smoothstep(.01,.07,aTint.r-aTint.g)*(1.-.45*step(.45,aTint.a)));
        if((aTint.r-aTint.g>.025&&aTint.r<.45&&aTint.a<.05)||(aTint.a>.07&&aTint.a<.18)) p.xyz*=1.+.02*s/length(p.xyz); gl_Position=projectionMatrix*p;
      }` });
    this.cast = new THREE.MeshDepthMaterial({ side: THREE.DoubleSide });
    this.meshes = file.meshes.map(({ g, groups, keys }) => {
      const one = g.clone();
      one.morphTargetsRelative = g.morphTargetsRelative;
      one.clearGroups();
      const list = groups.map(([k, from, n], i) => { one.addGroup(from, n, i); return this.mats[k]; });
      const m = new THREE.SkinnedMesh(one, list);
      const line = new THREE.SkinnedMesh(one, groups.map(() => this.ink));
      const dark = new THREE.SkinnedMesh(one, groups.map(() => this.cast));
      [m, line, dark].forEach(x => { x.bind(this.skeleton, new THREE.Matrix4()); x.frustumCulled = false; x.userData.keep = true; this.root.add(x); });
      line.layers.set(1);
      dark.layers.set(2);
      line.morphTargetInfluences = dark.morphTargetInfluences = m.morphTargetInfluences;
      m.layers.set(1);
      return { m, keys: Object.fromEntries(keys.map((k, i) => [k, i])) };
    });
    const n = bones.length;
    this.n = n;
    this.q = new Float32Array(n * 4);
    this.p = new Float32Array(n * 3);
    this.s = new Float32Array(n * 3).fill(1);
    this.face = {};
    this.layers = [];
    this.extra = {};
    this.mouthSuppress = 0;
    this.play(look.start, 0);
  }

  toon(img, relief, matter, o) {
    const tex = (i, color) => { const t = new THREE.Texture(i); if (color) t.colorSpace = THREE.SRGBColorSpace; t.flipY = false; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 16; t.needsUpdate = true; this.texs.push(t); return t; };
    return new THREE.ShaderMaterial({
      side: THREE.DoubleSide, vertexShader: SKIN_VS, fragmentShader: SKIN_FS,
      uniforms: { ...this.u, map: { value: tex(img, true) }, tRelief: { value: relief ? tex(relief) : null }, tMatter: { value: matter ? tex(matter) : null }, uFace: { value: o.face ? 1 : 0 }, uRelief: { value: relief ? o.relief ?? 1 : 0 }, uHas: { value: matter ? 1 : 0 }, uWeave: { value: o.weave || 0 } },
    });
  }

  shadow(renderer, span, at) {
    const S = this.shade ||= (() => {
      const rt = new THREE.WebGLRenderTarget(2048, 2048, { depthTexture: new THREE.DepthTexture(2048, 2048, THREE.UnsignedIntType) }), cam = new THREE.OrthographicCamera(-1, 1, 1, -1, .1, 12);
      cam.layers.set(2);
      return { rt, cam };
    })(), { rt, cam } = S, u = this.u, was = renderer.getRenderTarget();
    cam.left = cam.bottom = -span;
    cam.right = cam.top = span;
    cam.position.copy(u.uKey.value).multiplyScalar(6).add(at);
    cam.lookAt(at);
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(this.root, cam);
    renderer.setRenderTarget(was);
    u.tShadow.value = rt.depthTexture;
    u.uShadowM.value.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    u.uSoft.value = 1;
  }

  play(name, fade = .35, o = {}) {
    const c = this.file.clips[name];
    if (!c) return;
    this.name = name;
    this.layers.push({ c, name, t: o.at || 0, w: fade ? 0 : 1, fade, rate: o.rate || 1 });
    if (!fade) this.layers = this.layers.slice(-1);
    if (this.layers.length > 4) this.layers.shift();
  }

  follow(t, k) { const l = this.layers[this.layers.length - 1]; l.t += (t - l.t) * k; }

  get left() { const l = this.layers[this.layers.length - 1]; return l.c.loop ? Infinity : l.c.length - l.t; }
  get time() { return this.layers[this.layers.length - 1].t; }

  shot(out) {
    const { c, t } = this.layers[this.layers.length - 1];
    if (!c.cam) return null;
    const x = Math.max(0, Math.min(c.n - 1, t * c.fps)), i = Math.min(c.n - 2, Math.floor(x)), f = x - i, w = c.cw;
    const jump = Math.hypot(c.cam[(i + 1) * w] - c.cam[i * w], c.cam[(i + 1) * w + 1] - c.cam[i * w + 1], c.cam[(i + 1) * w + 2] - c.cam[i * w + 2]) > .55;
    if (jump) {
      const pick = f < .5 ? i : i + 1;
      for (let k = 0; k < w; k++) out[k] = c.cam[pick * w + k];
      return out;
    }
    const at = [Math.max(0, i - 1), i, i + 1, Math.min(c.n - 1, i + 2)];
    for (let k = 0; k < w; k++) {
      const [a, b, d, e] = at.map(j => c.cam[j * w + k]);
      out[k] = b + .5 * f * (d - a + f * (2 * a - 5 * b + 4 * d - e + f * (3 * (b - d) + e - a)));
    }
    return out;
  }

  sample(l, w) {
    const { c } = l, { q, p, s, n } = this, x = Math.max(0, Math.min(c.n - 1, l.t * c.fps)), i = Math.min(c.n - 2, Math.floor(x)), f = x - i, N = c.n;
    const i0 = i > 0 ? i - 1 : c.loop ? N - 2 : 0, i2 = i + 1, i3 = i + 2 < N ? i + 2 : c.loop ? 1 : N - 1;
    const cr = (a, b, d, e) => b + .5 * f * (d - a + f * (2 * a - 5 * b + 4 * d - e + f * (3 * (b - d) + e - a)));
    const mq = this.tq ||= new Float32Array(n * 4), mp = this.tp ||= new Float32Array(n * 3);
    mq.set(c.q0);
    mp.set(c.p0);
    for (let a = 0; a < c.r.length; a++) {
      const base = a * 4 * N, b = c.r[a] * 4;
      let d0 = 0, d2 = 0, d3 = 0;
      for (let k = 0; k < 4; k++) {
        const o = base + k * N, v1 = c.q[o + i];
        d0 += v1 * c.q[o + i0];
        d2 += v1 * c.q[o + i2];
        d3 += v1 * c.q[o + i3];
      }
      const s0 = d0 < 0 ? -1 : 1, s2 = d2 < 0 ? -1 : 1, s3 = d3 < 0 ? -1 : 1, smooth = Math.abs(d2) > 9.4e8;
      let len = 0;
      for (let k = 0; k < 4; k++) {
        const o = base + k * N, v0 = c.q[o + i0] * s0, v1 = c.q[o + i], v2 = c.q[o + i2] * s2, v3 = c.q[o + i3] * s3;
        const v = (smooth ? cr(v0, v1, v2, v3) : v1 + (v2 - v1) * f) / 32767;
        mq[b + k] = v;
        len += v * v;
      }
      if (len > 1e-8) { const inv = 1 / Math.sqrt(len); for (let k = 0; k < 4; k++) mq[b + k] *= inv; }
    }
    for (let a = 0; a < c.m.length; a++) {
      const base = a * 3 * N, b = c.m[a] * 3;
      for (let k = 0; k < 3; k++) { const o = base + k * N; mp[b + k] += cr(c.p[o + i0], c.p[o + i], c.p[o + i2], c.p[o + i3]) / 32767 * c.ms; }
    }
    const size = this.ts ||= new Float32Array(n * 3);
    size.fill(1);
    for (let a = 0; a < c.b.length; a++) { const at = a * 3 * N + i, b = c.b[a] * 3; for (let k = 0; k < 3; k++) { const j = at + k * N; size[b + k] = (c.sc[j] + (c.sc[j + 1] - c.sc[j]) * f) / 8192; } }
    const one = w >= 1;
    for (let b = 0; b < n; b++) {
      const j = b * 4, g = one || q[j] * mq[j] + q[j + 1] * mq[j + 1] + q[j + 2] * mq[j + 2] + q[j + 3] * mq[j + 3] >= 0 ? 1 : -1;
      for (let k = 0; k < 4; k++) q[j + k] = one ? mq[j + k] : q[j + k] + (mq[j + k] * g - q[j + k]) * w;
    }
    for (let k = 0; k < n * 3; k++) { p[k] = one ? mp[k] : p[k] + (mp[k] - p[k]) * w; s[k] = one ? size[k] : s[k] + (size[k] - s[k]) * w; }
    for (const k in this.face) this.face[k] *= 1 - w;
    c.ku.forEach((k, a) => {
      const o = a * N, mv = Math.max(0, Math.min(1, cr(c.k[o + i0], c.k[o + i], c.k[o + i2], c.k[o + i3]) / 255));
      this.face[k] = (this.face[k] || 0) + mv * w;
    });
  }

  tick(dt, after) {
    for (const l of this.layers) {
      l.t += dt * l.rate;
      if (l.c.loop) l.t %= l.c.length;
      l.w = l.fade ? Math.min(1, l.w + dt / l.fade) : 1;
    }
    const full = this.layers.findLastIndex(l => l.w >= 1);
    if (full > 0) this.layers.splice(0, full);
    this.layers.forEach((l, i) => this.sample(l, i ? l.w * l.w * (3 - 2 * l.w) : 1));
    this.bones.forEach((b, i) => {
      b.quaternion.set(this.q[i * 4], this.q[i * 4 + 1], this.q[i * 4 + 2], this.q[i * 4 + 3]).normalize();
      b.position.set(this.p[i * 3], this.p[i * 3 + 1], this.p[i * 3 + 2]);
      b.scale.set(this.s[i * 3], this.s[i * 3 + 1], this.s[i * 3 + 2]);
    });
    after?.(this);
    const ms = Math.max(0, Math.min(1, this.mouthSuppress || 0)), vals = {};
    this.meshes.forEach(({ keys }) => {
      for (const k in keys) {
        const base = (this.face[k] || 0) * (ms > .01 && k.startsWith("Mouth_") ? 1 - ms : 1);
        vals[k] = Math.max(0, Math.min(1, Math.max(base, this.extra[k] || 0)));
      }
    });
    const wL = Math.max(vals.EYE_Wink_L || 0, vals.EYE_Wink_L_Unagi || 0);
    const wR = Math.max(vals.EYE_Wink_R || 0, vals.EYE_Wink_R_Unagi || 0);
    if (vals.Eye_Close) vals.Eye_Close *= 1 - Math.max(wL, wR);
    if (vals.Eye_Close_Unagi) vals.Eye_Close_Unagi *= 1 - Math.max(wL, wR);
    const cL = Math.max(vals.Eye_Close || 0, vals.Eye_Close_Unagi || 0, wL);
    const cR = Math.max(vals.Eye_Close || 0, vals.Eye_Close_Unagi || 0, wR);
    const cAny = Math.max(cL, cR);
    if (vals.Eye_Open_L) vals.Eye_Open_L *= 1 - cL;
    if (vals.Eye_Open_R) vals.Eye_Open_R *= 1 - cR;
    if (vals.Eye_Open_L_Unagi) vals.Eye_Open_L_Unagi *= 1 - cL;
    if (vals.Eye_Open_R_Unagi) vals.Eye_Open_R_Unagi *= 1 - cR;
    if (vals["Eye_半闭"]) vals["Eye_半闭"] *= 1 - cAny;
    this.meshes.forEach(({ m, keys }) => { for (const k in keys) m.morphTargetInfluences[keys[k]] = vals[k] || 0; });
  }

  bone(name) { return this.bones[this.by[name]]; }

  hold(pairs) {
    const inv = M1.copy(this.root.matrixWorld).invert();
    this.held = pairs.map(([top, next], i) => {
      const b = this.bone(next), h = this.held?.[i] || { top: this.bone(top), next: b, at: new THREE.Vector3(), q: new THREE.Quaternion() };
      b.updateWorldMatrix(true, false);
      M2.multiplyMatrices(inv, b.matrixWorld);
      h.at.setFromMatrixPosition(M2);
      h.q.setFromRotationMatrix(M3.extractRotation(M2));
      return h;
    });
  }

  pin() {
    const turn = Q1.setFromRotationMatrix(M1.extractRotation(this.root.matrixWorld));
    for (const h of this.held) {
      h.next.updateWorldMatrix(true, false);
      const from = V1.setFromMatrixPosition(h.top.matrixWorld), now = V2.setFromMatrixPosition(h.next.matrixWorld).sub(from).normalize();
      const to = V4.copy(h.at).applyMatrix4(this.root.matrixWorld), want = V3.copy(to).sub(from).normalize();
      const up = Q2.setFromRotationMatrix(M2.extractRotation(h.top.parent.matrixWorld)).invert(), swing = Q3.setFromUnitVectors(now, want);
      const world = Q4.setFromRotationMatrix(M2.extractRotation(h.top.matrixWorld)).premultiply(swing);
      h.top.quaternion.copy(up).multiply(world);
      h.next.quaternion.copy(world).invert().multiply(turn).multiply(h.q);
      h.top.updateWorldMatrix(false, false);
      h.next.position.copy(to).applyMatrix4(M3.copy(h.top.matrixWorld).invert());
    }
  }

  swing(dt, still) {
    if (!this.hung.length) return;
    const inv = M1.copy(this.root.matrixWorld).invert();
    for (const h of this.hung) {
      h.hand.updateWorldMatrix(true, false);
      const m = M2.multiplyMatrices(inv, h.hand.matrixWorld).multiply(h.inverse), at = V1.copy(h.at).applyMatrix4(m), own = Q1.setFromRotationMatrix(M3.extractRotation(m));
      if (still || !h.home) (h.home ||= new THREE.Vector3()).copy(at);
      if (!h.on || at.distanceTo(h.pivot) > .4) { h.bob.copy(h.dir).applyQuaternion(own).multiplyScalar(h.len).add(at); h.v.set(0, 0, 0); h.on = true; }
      const from = V2.copy(h.pivot), n = Math.max(1, Math.ceil(Math.min(dt, .1) / .004)), s = Math.min(dt, .1) / n;
      if (!h.pivot.lengthSq()) from.copy(at);
      for (let i = 1; i <= n; i++) {
        const top = V3.lerpVectors(from, at, i / n), was = V4.copy(h.bob);
        h.v.y -= 16 * s;
        h.v.multiplyScalar(Math.exp(-7 * s));
        h.bob.addScaledVector(h.v, s).sub(top).setLength(h.len).add(top);
        if (s > 0) h.v.copy(h.bob).sub(was).divideScalar(s);
      }
      h.pivot.copy(at);
      const far = Math.max(0, Math.min(1, (at.distanceTo(h.home) - .04) / .1)), down = Q2.setFromUnitVectors(h.dir, V3.copy(h.bob).sub(at).normalize());
      h.bone.position.copy(at);
      h.bone.quaternion.copy(own).slerp(down, far * far * (3 - 2 * far));
    }
  }

  local(name, x, y, z) {
    const b = this.bone(name);
    if (!b) return;
    b.quaternion.multiply(Q2.setFromEuler(E1.set(x, y, z, "XYZ")));
  }

  turn(name, x, y, z) {
    const b = this.bone(name);
    if (!b) return;
    this.root.updateWorldMatrix(true, false);
    b.parent.updateWorldMatrix(true, false);
    const up = Q1.setFromRotationMatrix(M1.extractRotation(this.root.matrixWorld).invert().multiply(M2.extractRotation(b.parent.matrixWorld)));
    b.quaternion.premultiply(Q2.setFromEuler(E1.set(x, y, z, "YXZ")).multiply(up).premultiply(Q3.copy(up).invert()));
  }

  dispose() {
    this.meshes.forEach(({ m }) => m.geometry.dispose());
    this.texs.forEach(t => t.dispose());
    Object.values(this.mats).forEach(m => m.dispose());
    this.ink.dispose();
    this.cast.dispose();
    this.shade?.rt.depthTexture.dispose();
    this.shade?.rt.dispose();
    this.skeleton.dispose();
  }
}
const Q1 = new THREE.Quaternion(), Q2 = new THREE.Quaternion(), Q3 = new THREE.Quaternion(), Q4 = new THREE.Quaternion(), M1 = new THREE.Matrix4(), M2 = new THREE.Matrix4(), M3 = new THREE.Matrix4(), E1 = new THREE.Euler(), V1 = new THREE.Vector3(), V2 = new THREE.Vector3(), V3 = new THREE.Vector3(), V4 = new THREE.Vector3();

export class Spring {
  constructor(stiff = 160, damp = 12) { this.k = stiff; this.c = damp; this.x = 0; this.v = 0; this.to = 0; }
  tick(dt) { for (let t = Math.min(dt, .05); t > 0; t -= .008) { const h = Math.min(t, .008); this.v += ((this.to - this.x) * this.k - this.v * this.c) * h; this.x += this.v * h; } return this.x; }
}

export class Ears {
  constructor(a, left, right) {
    this.a = a;
    this.sides = [[left, 1], [right, -1]].map(([name, s]) => ({ name, s, out: new Spring(210, 11), tip: new Spring(190, 10), yaw: new Spring(150, 13), next: 1 + Math.random() * 3, flick: [] }));
  }
  tick(dt, T, { out = 0, tip = 0, side = 0, nervous = 1 }) {
    this.sides.forEach(e => {
      if ((e.next -= dt * nervous) < 0) {
        e.next = 1.4 + Math.random() * 4.5;
        e.flick = [T, T + .13, ...(Math.random() > .55 ? [T + .3, T + .41] : [])];
      }
      const on = e.flick.reduce((n, t) => n + (T > t ? 1 : 0), 0) % 2;
      if (e.flick.length && T > e.flick[e.flick.length - 1] + .05) e.flick = [];
      e.out.to = out + (on ? .34 : 0);
      e.tip.to = tip + (on ? .12 : 0);
      e.yaw.to = side * (side * e.s > 0 ? .5 : .26);
      this.a.turn(e.name, e.tip.tick(dt), e.yaw.tick(dt), -e.s * e.out.tick(dt));
    });
  }
}

export class Gaze {
  constructor(a, left, right, max = [.3, .2]) { this.a = a; this.names = [left, right]; this.max = max; this.x = 0; this.y = 0; this.dx = 0; this.dy = 0; this.next = .6; this.spot = 0; }
  tick(dt, x, y, free, close = false) {
    if ((this.next -= dt) < 0) {
      this.next = (close ? .55 : .8) + Math.random() * (close ? 1.5 : 2.1);
      if (close && Math.random() < .72) {
        this.spot = (this.spot + 1 + (Math.random() > .5 ? 1 : 0)) % 3;
        const pts = [[-.14, -.04], [.14, -.04], [0, .09]][this.spot];
        this.dx = pts[0] + (Math.random() - .5) * .05;
        this.dy = pts[1] + (Math.random() - .5) * .04;
      } else {
        this.dx = (Math.random() - .5) * .22;
        this.dy = (Math.random() - .5) * .12;
      }
    }
    const k = 1 - Math.exp(-dt * 32), tx = Math.max(-1, Math.min(1, x + this.dx * free)) * free, ty = Math.max(-1, Math.min(1, y + this.dy * free)) * free;
    this.x += (tx - this.x) * k;
    this.y += (ty - this.y) * k;
    this.names.forEach(n => this.a.turn(n, this.y * this.max[1], this.x * this.max[0], 0));
  }
}

const FINGERS = ["B", "C", "D", "E"];
const REST_CURL = [0, .025, .055, .095];
const SPLAY_DIR = [1, .25, -.35, -.95];
export class Hands {
  constructor(a, cfg) {
    this.a = a;
    this.ax1 = cfg[0];
    this.ax2 = cfg[1];
    this.sgn = cfg[2];
    this.calm = cfg[3] || 1;
    this.sides = ["L", "R"].map((side, i) => ({
      side, sign: i ? -1 : 1, next: 1.2 + Math.random() * 2.8 * this.calm, hold: 0, mode: 0, idx: 0,
      wristX: new Spring(55, 11), wristZ: new Spring(55, 11), roll: new Spring(48, 10), thumb: new Spring(75, 13),
      base: [0, 0, 0, 0], f: Array.from({ length: 4 }, () => new Spring(95, 14)), splay: new Spring(65, 12),
    }));
  }
  tick(dt, T, { active, br, joy, upset, over, beat, talk }) {
    for (const h of this.sides) {
      if (!active) {
        h.wristX.to = h.wristZ.to = h.roll.to = h.thumb.to = h.splay.to = 0;
        for (let i = 0; i < 4; i++) h.f[i].to = 0;
        h.wristX.tick(dt); h.wristZ.tick(dt); h.roll.tick(dt); h.thumb.tick(dt); h.splay.tick(dt);
        for (let i = 0; i < 4; i++) h.f[i].tick(dt);
        continue;
      }
      if ((h.hold -= dt) <= 0 && (h.next -= dt) <= 0) {
        const r = Math.random();
        if (r < .42) {
          h.mode = 1;
          h.idx = Math.floor(Math.random() * 4);
          h.hold = .32 + Math.random() * .35;
          h.next = (1.4 + Math.random() * 3.2) * this.calm;
        } else if (r < .72) {
          h.mode = 2;
          const drift = (Math.random() - .5) * .11 / this.calm;
          h.base = h.base.map((_, i) => drift + (Math.random() - .5) * .04 + REST_CURL[i] * .4);
          h.wristX.to = (Math.random() - .5) * .07 / this.calm;
          h.wristZ.to = (Math.random() - .5) * .05 / this.calm;
          h.roll.to = (Math.random() - .5) * .06 / this.calm;
          h.thumb.to = (Math.random() - .5) * .08;
          h.splay.to = (Math.random() - .5) * .035;
          h.hold = .7;
          h.next = (2.6 + Math.random() * 4.4) * this.calm;
        } else {
          h.mode = 3;
          h.idx = Math.random() > .5 ? 0 : 3;
          h.hold = .55 + Math.random() * .4;
          h.next = (2.2 + Math.random() * 4.2) * this.calm;
        }
      }
      const knead = joy > .2 ? Math.sin(T * (this.calm < 1 ? 3.2 : 1.6) + (h.sign > 0 ? 0 : 2.1)) * .11 * joy : 0;
      const tension = upset * .22 + (this.calm < 1 ? joy * .06 : -joy * .05);
      const beatPulse = beat > .3 ? Math.max(0, Math.sin(T * 5.8 + (h.sign > 0 ? 0 : 1.2))) * (beat - .3) * .12 : 0;
      const wx = h.wristX.tick(dt) + br * .008;
      const wz = h.wristZ.tick(dt) + (over ? .015 * h.sign : 0);
      this.a.local(`DEF-Hand.${h.side}`, wx, 0, wz);
      const th = (h.thumb.tick(dt) + tension * .45 + knead * .4 + br * .008) * this.sgn;
      this.a.local(`DEF-FingerA01.${h.side}`, 0, 0, th * .65);
      this.a.local(`DEF-FingerA02.${h.side}`, 0, 0, th * .9);
      const sp = h.splay.tick(dt) + (talk > .15 ? .018 : 0) - upset * .02;
      for (let i = 0; i < 4; i++) {
        let extra = 0;
        if (h.hold > 0) {
          if (h.mode === 1) {
            const dist = Math.abs(i - h.idx);
            extra = dist === 0 ? .17 / this.calm : dist === 1 ? .045 / this.calm : 0;
          } else if (h.mode === 3) {
            const wave = Math.max(0, Math.sin((h.hold * 6 + i * .7)));
            extra = wave * .12 / this.calm;
          }
        }
        h.f[i].to = h.base[i] + extra + knead * (1 + i * .15) + tension + (i === 0 || i === 1 ? beatPulse : 0) + br * .012 - (over ? .025 : 0);
        const w = h.f[i].tick(dt) * this.sgn;
        const name = FINGERS[i];
        this.a.local(`DEF-Finger${name}01.${h.side}`, this.ax1 === "x" ? w : 0, sp * SPLAY_DIR[i] * h.sign, this.ax1 === "z" ? w : 0);
        this.a.local(`DEF-Finger${name}02.${h.side}`, this.ax2 === "x" ? w * 1.2 : 0, 0, this.ax2 === "z" ? w * 1.2 : 0);
        this.a.local(`DEF-Finger${name}03.${h.side}`, this.ax2 === "x" ? w * .85 : 0, 0, this.ax2 === "z" ? w * .85 : 0);
      }
    }
  }
}

export class Bust {
  constructor(a, [left, right, power = 1]) {
    this.a = a;
    this.bones = [left, right];
    this.power = power;
    this.sx = new Spring(135, 11);
    this.sy = new Spring(150, 10.5);
    this.sy2 = new Spring(142, 10.8);
    this.ready = false;
    this.p = new THREE.Vector3();
  }
  tick(dt, br) {
    const sp = this.a.bone("DEF-Spine04");
    if (!sp || (!this.a.bone(this.bones[0]) && !this.a.bone(this.bones[1]))) return;
    sp.updateWorldMatrix(true, false);
    sp.getWorldPosition(this.p);
    if (!this.ready) {
      this.sx.x = this.sx.to = this.p.x;
      this.sy.x = this.sy.to = this.sy2.x = this.sy2.to = this.p.y;
      this.ready = true;
      return;
    }
    this.sx.to = this.p.x;
    this.sy.to = this.p.y;
    this.sy2.to = this.p.y;
    const lx = Math.max(-.09, Math.min(.09, (this.sx.tick(dt) - this.p.x) * 2.2 * this.power));
    const ly1 = Math.max(-.12, Math.min(.12, ((this.sy.tick(dt) - this.p.y) * 2.6 + br * .016) * this.power));
    const ly2 = Math.max(-.12, Math.min(.12, ((this.sy2.tick(dt) - this.p.y) * 2.5 + br * .015) * this.power));
    this.a.turn(this.bones[0], ly1, lx, lx * .25);
    this.a.turn(this.bones[1], ly2, lx, -lx * .25);
  }
}

export function hearts(root, map, n = 7) {
  const list = Array.from({ length: n }, () => {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({ map, color: "#ff6a94", transparent: true, depthWrite: false, toneMapped: false }));
    s.visible = false;
    s.layers.set(1);
    root.add(s);
    return { s, t: 9, x: 0, y: 0, z: 0 };
  });
  let at = 0;
  return {
    tick(T, dt, on, spot) {
      if (on && T > at) {
        at = T + .34;
        const a = list.find(q => q.t > 1.9);
        if (a) Object.assign(a, { t: 0, ...spot() });
      }
      list.forEach(a => {
        a.t += dt;
        a.s.visible = a.t < 1.9;
        if (!a.s.visible) return;
        a.s.position.set(a.x + Math.sin(a.t * 4 + a.x * 30) * .008, a.y + a.t * .07, a.z);
        a.s.scale.setScalar(.026 * Math.min(1, a.t * 6));
        a.s.material.opacity = Math.min(1, (1.9 - a.t) * 2);
      });
    },
  };
}
