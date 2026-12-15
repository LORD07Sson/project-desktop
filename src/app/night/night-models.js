import * as THREE from "three";
import { lit, mesh, dice, canvas } from "./night-kit.js";
import bin from "./models.bin?url";
import shadeTv from "./shade-tv.webp?url";
import shadeProps from "./shade-props.webp?url";
import shadeRoom from "./shade-room.webp?url";
import woodDark from "./wood-dark.webp?url";
import woodLight from "./wood-light.webp?url";
import springBin from "./season-spring.bin?url";
import summerBin from "./season-summer.bin?url";
import autumnBin from "./season-autumn.bin?url";
import halloweenBin from "./season-halloween.bin?url";
import winterBin from "./season-winter.bin?url";
import springShade from "./season-spring.webp?url";
import summerShade from "./season-summer.webp?url";
import autumnShade from "./season-autumn.webp?url";
import halloweenShade from "./season-halloween.webp?url";
import winterShade from "./season-winter.webp?url";

const SEASONS = { spring: [springBin, springShade], summer: [summerBin, summerShade], autumn: [autumnBin, autumnShade], halloween: [halloweenBin, halloweenShade], winter: [winterBin, winterShade] };

const SLOTS = ["shell", "panel", "black", "rubber", "chrome", "steel", "button", "accent", "grille", "gold", "wood", "paper"];
const BASE = {
  shell: ["#b5ad9c", .44], panel: ["#3b3546", .46], black: ["#17141c", .32], rubber: ["#100e13", .8], chrome: ["#dcd8e0", .16, .82], steel: ["#a7a1b0", .34, .62],
  button: ["#cfc6b4", .44], accent: ["#b01c2c", .34], grille: ["#2d2936", .55, .35], gold: ["#c08a45", .26, .8], wood: ["#e6c9b4", .36, 0, 1], paper: ["#d9d2c2", .74],
};

const VERT = "attribute vec3 aRMW; varying vec3 vRMW,vOP,vON; varying vec2 vAo;\nvoid main() {\nvRMW=aRMW; vOP=position; vON=normal; vAo=uv;";
const HEAD = `
varying vec3 vRMW,vOP,vON; varying vec2 vAo; uniform sampler2D tShade,tWoodA,tWoodB,tGrit; vec3 mShade; float mRough;
vec3 mAxis(){ vec3 n=abs(vON); n=pow(n,vec3(8.)); return n/(n.x+n.y+n.z); }
vec3 mWood(sampler2D t, vec3 p, vec3 w){ return texture2D(t,p.zy).rgb*w.x+texture2D(t,p.xz).rgb*w.y+texture2D(t,p.xy).rgb*w.z; }
vec2 mGrit(vec3 p, vec3 w){ return texture2D(tGrit,p.zy).rg*w.x+texture2D(tGrit,p.xz).rg*w.y+texture2D(tGrit,p.xy).rg*w.z; }
vec3 mBump(vec3 p, vec3 n, float h){ vec3 dx=dFdx(p), dy=dFdy(p), a=cross(dy,n), b=cross(n,dx); float d=dot(dx,a); return normalize(abs(d)*n-sign(d)*(dFdx(h)*a+dFdy(h)*b)); }
`;
const COLOR = `
#include <color_fragment>
mShade=texture2D(tShade,vAo).rgb; mRough=vRMW.x; vec3 mW=mAxis(); vec2 mG=mGrit(vOP*.42,mW); float mF=length(fwidth(vOP)), mH=mGrit(vOP*.9,mW).g*.0011*smoothstep(.0011,.0034,mF)*(1.-smoothstep(.002,.012,mF));
if(vRMW.z>.5){
  float sh=fract(vRMW.z)*7.; vec3 w=vRMW.z<2.?mWood(tWoodA,vOP*.36+sh,mW):mWood(tWoodB,vOP*.42+sh,mW); float l=dot(w,vec3(.3,.6,.1));
  diffuseColor.rgb*=w; mRough=mix(.4,.24,smoothstep(.02,.3,l)); mH=l*.006;
}
float mPaint=1.-smoothstep(.38,.46,vRMW.y), mEdge=1.-mShade.g, mCave=1.-mShade.b;
float mWear=smoothstep(.45,.95,mEdge+(mG.r-.5)*.9)*mPaint;
diffuseColor.rgb=mix(diffuseColor.rgb,diffuseColor.rgb*1.5+.025,mWear*.5);
diffuseColor.rgb*=mix(1.,.5,smoothstep(.15,.8,mCave)*(.45+mG.r*.8)*(1.-mEdge*.6));
diffuseColor.rgb*=mix(.93,1.05,mG.r);
mRough=clamp(mRough+(mG.r-.5)*.16+mWear*.12+mCave*.12,.05,1.); mH*=mPaint;
`;
const AO = `
float mAo=mShade.r, mNv=clamp(dot(normalize(normal),normalize(vViewPosition)),0.,1.), mSo=clamp(pow(mNv+mAo,exp2(-16.*roughnessFactor-1.))-1.+mAo,0.,1.);
reflectedLight.indirectDiffuse*=mAo; reflectedLight.directDiffuse*=mix(1.,mAo,.6); reflectedLight.indirectSpecular*=mix(mSo,1.,.15); reflectedLight.directSpecular*=mix(1.,mAo,.7);
`;

function grit() {
  const S = 256, [c, x] = canvas(S, S), d = x.createImageData(S, S), { rnd } = dice(77);
  const field = n => {
    const g = Float32Array.from({ length: n * n }, rnd);
    return (u, v) => {
      const a = u * n, b = v * n, i = Math.floor(a), j = Math.floor(b), f = a - i, k = b - j, s = f * f * (3 - 2 * f), t = k * k * (3 - 2 * k);
      const at = (p, q) => g[(q % n) * n + p % n];
      return (at(i, j) * (1 - s) + at(i + 1, j) * s) * (1 - t) + (at(i, j + 1) * (1 - s) + at(i + 1, j + 1) * s) * t;
    };
  };
  const a = [4, 9, 21, 48, 110].map(field), b = [64, 128].map(field);
  for (let j = 0; j < S; j++) for (let i = 0; i < S; i++) {
    const u = i / S, v = j / S, r = a.reduce((m, f, k) => m + f(u, v) * [.4, .26, .16, .1, .08][k], 0), g = b[0](u, v) * .5 + b[1](u, v) * .5;
    d.data.set([Math.min(255, Math.max(0, (r - .5) * 1.9 + .5) * 255), g * 255, 0, 255], (j * S + i) * 4);
  }
  x.putImageData(d, 0, 0);
  return c;
}

const picture = async src => {
  const i = new window.Image();
  i.src = src;
  await i.decode();
  return i;
};

const download = url => fetch(url).then(r => { if (!r.ok) throw new Error("models"); return r.arrayBuffer(); });

let stock = null;
const packs = new Map();
function unpack(raw) {
  const n = new DataView(raw).getUint32(0, true), head = JSON.parse(new window.TextDecoder().decode(new Uint8Array(raw, 4, n))), from = 4 + n;
  const parts = {};
  for (const [name, h] of Object.entries(head)) {
    let at = from + h.at;
    const take = (T, k) => { const a = new T(raw.slice(at, at + k * T.BYTES_PER_ELEMENT)); at += k * T.BYTES_PER_ELEMENT; return a; };
    const axes = [0, 1, 2].map(() => take(Int16Array, h.v)), uvs = [0, 1].map(() => take(Uint16Array, h.v)), index = take(Uint16Array, h.i), normals = [0, 1, 2].map(() => take(Int8Array, h.v)), slot = take(Uint8Array, h.v), coat = h.f ? [take(Uint8Array, h.v), take(Uint8Array, h.v)] : null;
    const p = new Float32Array(h.v * 3), q = new Float32Array(h.v * 3), uv = new Float32Array(h.v * 2), k = h.s / 2 / 32767;
    for (let i = 0; i < h.v; i++) {
      const l = Math.hypot(normals[0][i], normals[1][i], normals[2][i]) || 1;
      for (let a = 0; a < 3; a++) {
        p[i * 3 + a] = axes[a][i] * k + h.c[a];
        q[i * 3 + a] = normals[a][i] / l;
      }
      uv[i * 2] = uvs[0][i] / 65535;
      uv[i * 2 + 1] = uvs[1][i] / 65535;
    }
    parts[name] = { p, q, uv, index, slot, coat, meta: h.meta, paint: h.paint };
  }
  return parts;
}
async function load() {
  const [raw, ...pics] = await Promise.all([download(bin), ...[shadeTv, shadeProps, woodDark, woodLight, shadeRoom].map(picture)]);
  return { parts: unpack(raw), pics, grit: grit() };
}
async function loadSeason(name) {
  const [raw, shade] = await Promise.all([download(SEASONS[name][0]), picture(SEASONS[name][1])]);
  return { parts: unpack(raw), shade };
}

const paints = new Map();
const tone = v => {
  const key = v.join();
  if (!paints.has(key)) {
    const c = new THREE.Color(v[0]);
    paints.set(key, [c.r, c.g, c.b, v[1], v[2] || 0, v[3] || 0]);
  }
  return paints.get(key);
};

export async function modelKit(season) {
  stock ||= load().catch(e => { stock = null; throw e; });
  if (SEASONS[season] && !packs.has(season)) packs.set(season, loadSeason(season).catch(() => { packs.delete(season); return null; }));
  const [{ parts: own, pics, grit: dirt }, pack] = await Promise.all([stock, packs.get(season)]), parts = { ...own, ...pack?.parts };
  const tex = (img, color, wrap) => {
    const t = new THREE.Texture(img);
    if (color) t.colorSpace = THREE.SRGBColorSpace;
    if (wrap) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  };
  const shared = { tWoodA: { value: tex(pics[2], true, true) }, tWoodB: { value: tex(pics[3], true, true) }, tGrit: { value: tex(dirt, false, true) } };
  const skin = pic => {
    const shade = tex(pic), m = lit({ vertexColors: true, roughness: .4, side: THREE.DoubleSide }), base = m.onBeforeCompile;
    m.onBeforeCompile = s => {
      base(s);
      Object.assign(s.uniforms, shared, { tShade: { value: shade } });
      s.vertexShader = s.vertexShader.replace("void main() {", VERT);
      s.fragmentShader = s.fragmentShader.replace("void main() {", `${HEAD}\nvoid main() {`).replace("#include <color_fragment>", COLOR)
        .replace("#include <roughnessmap_fragment>", "float roughnessFactor=mRough;").replace("#include <metalnessmap_fragment>", "float metalnessFactor=vRMW.y;")
        .replace("#include <normal_fragment_maps>", "#include <normal_fragment_maps>\nnormal=mBump(-vViewPosition,normal,mH);").replace("#include <aomap_fragment>", AO);
    };
    m.customProgramCacheKey = () => "night-model";
    m.userData.model = true;
    m.addEventListener("dispose", () => shade.dispose());
    return m;
  };
  const tv = skin(pics[0]), props = skin(pics[1]), room = skin(pics[4]), extra = pack ? skin(pack.shade) : null, ROOM = ["sofa", "vacuum", "dock", "sidebrush", "clapper", "mixer", "lava", "lamp", "speaker", "can", "script_stack", "figurine"];
  const geometry = (name, paint, scale = 1) => {
    const s = parts[name], n = s.slot.length, color = new Float32Array(n * 3), rmw = new Float32Array(n * 3), set = SLOTS.map(k => tone(paint?.[k] || s.paint?.[k] || BASE[k]));
    for (let i = 0; i < n; i++) {
      const c = set[s.slot[i]];
      color.set(c.slice(0, 3), i * 3);
      rmw.set(c.slice(3), i * 3);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(scale === 1 ? s.p.slice() : s.p.map(v => v * scale), 3));
    g.setAttribute("normal", new THREE.BufferAttribute(s.q.slice(), 3));
    g.setAttribute("uv", new THREE.BufferAttribute(s.uv.slice(), 2));
    g.setAttribute("color", new THREE.BufferAttribute(color, 3));
    g.setAttribute("aRMW", new THREE.BufferAttribute(rmw, 3));
    if (s.coat) g.setAttribute("aFur", new THREE.BufferAttribute(Float32Array.from({ length: n * 2 }, (_, i) => i % 2 ? s.coat[1][i >> 1] / 255 : s.coat[0][i >> 1] / 1800), 2));
    g.setIndex(new THREE.BufferAttribute(s.index.slice(), 1));
    return g;
  };
  const only = (geo, name, keep) => {
    const { slot, index } = parts[name], out = [];
    for (let i = 0; i < index.length; i += 3) if (keep(SLOTS[slot[index[i]]])) out.push(index[i], index[i + 1], index[i + 2]);
    geo.setIndex(out);
    return geo;
  };
  return {
    geometry, only, tv, props, season: extra, wood: pics[2], meta: name => parts[name].meta,
    make: (name, paint, x = 0, y = 0, z = 0, scale = 1) => mesh(geometry(name, paint, scale), pack?.parts[name] ? extra : name.startsWith("tv_") ? tv : ROOM.includes(name) ? room : props, x, y, z),
    dispose() { Object.values(shared).forEach(u => u.value.dispose()); tv.dispose(); props.dispose(); room.dispose(); extra?.dispose(); },
  };
}
