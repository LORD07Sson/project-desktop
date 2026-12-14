import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

export const DISPLAY = "PdDela";
export const PIXEL = "PdTele";
export const TEXT = '"Manrope Variable", Manrope, sans-serif';

export const rays = {
  uRT: { value: 0 },
  rtD: { value: null },
  rtS: { value: null },
  rtL: { value: null },
  rtP: { value: null },
  rtN: { value: null },
  rtRes: { value: new THREE.Vector2(1, 1) },
  uStrip: { value: new THREE.Color(0, 0, 0) },
  uMir: { value: 0 },
  uMirVP: { value: new THREE.Matrix4() },
};

export const picture = { value: new THREE.Vector4(1, 1, 0, 1) };

export const RT_SAMPLE = `
uniform sampler2D rtD,rtS,rtL,rtP,rtN; uniform vec2 rtRes; uniform float uRT,uMir; uniform mat4 uMirVP; uniform vec3 uStrip;
struct RtHit{vec3 d; vec3 s; vec4 l;};
RtHit rtFetch(vec3 wp, vec3 wn){
  vec2 sz=vec2(textureSize(rtD,0)), fc=gl_FragCoord.xy/rtRes; if(uMir>.5){ vec4 mp=uMirVP*vec4(wp,1.); fc=clamp(mp.xy/mp.w*.5+.5,.001,.999); } vec2 q=fc*sz-.5, f=fract(q); ivec2 b=ivec2(floor(q)), m=ivec2(sz)-1;
  RtHit r; r.d=vec3(0.); r.s=vec3(0.); r.l=vec4(0.); float sum=0.; float eye=length(cameraPosition-wp);
  for(int i=0;i<4;i++){
    ivec2 o=ivec2(i&1,i>>1), c=clamp(b+o,ivec2(0),m);
    vec2 w2=mix(1.-f,f,vec2(o)); vec4 p=texelFetch(rtP,c,0); vec3 n=texelFetch(rtN,c,0).xyz;
    float w=(w2.x*w2.y+.02)*exp(-distance(p.xyz,wp)/(.02*eye+.01))*pow(max(dot(n,wn),0.),8.)+1e-6;
    r.d+=texelFetch(rtD,c,0).rgb*w; r.s+=texelFetch(rtS,c,0).rgb*w; r.l+=texelFetch(rtL,c,0)*w; sum+=w;
  }
  r.d/=sum; r.s/=sum; r.l/=sum; return r;
}`;

const LIT = `
#include <lights_fragment_end>
mat3 rv=mat3(viewMatrix); vec3 wp=cameraPosition+(-vViewPosition)*rv, ln=normal*rv, le=normalize(cameraPosition-wp);
for(int i=0;i<2;i++){
  vec2 q=vec2(i==0?3.27:6.05,1.12)-wp.yz; float r=length(q)+.1; vec3 d=vec3(0.,q/r);
  float a=exp(-r*.55)/(r+.22)*smoothstep(0.,.05,q.x)*smoothstep(8.9,8.2,abs(wp.x))*smoothstep(-2.6,.4,wp.z)*smoothstep(3.2,1.6,wp.z);
  vec3 c=uStrip*a; reflectedLight.directDiffuse+=c*max(dot(ln,d),0.)*diffuseColor.rgb*(1.-metalnessFactor);
  float s=pow(max(dot(ln,normalize(d+le)),0.),mix(180.,8.,roughnessFactor)); reflectedLight.directSpecular+=c*s*mix(vec3(.05),diffuseColor.rgb,metalnessFactor)*mix(5.,.6,roughnessFactor);
}
if(uRT>.5){
  vec3 gv=normalize(vNormal)*(gl_FrontFacing?1.:-1.), wn=gv*rv;
  RtHit h=rtFetch(wp,normalize(wn));
  vec3 ld=rv*normalize(h.l.xyz+1e-5), base=diffuseColor.rgb, nv=normalize(normal);
  float focus=clamp(length(h.l.xyz)/(h.l.w+1e-4),0.,1.);
  float relief=clamp(1.+(dot(nv,ld)-dot(gv,ld))*1.5*focus/max(dot(gv,ld),.35),.15,2.6);
  float rough=roughnessFactor, ndv=clamp(dot(nv,normalize(vViewPosition)),0.,1.);
  vec3 f0=mix(vec3(.04),base,metalnessFactor);
  vec4 k=rough*vec4(-1.,-.0275,-.572,.022)+vec4(1.,.0425,1.04,-.04); float a004=min(k.x*k.x,exp2(-9.28*ndv))*k.x+k.y;
  vec2 ab=vec2(-1.04,1.04)*a004+k.zw; vec3 spec=f0*ab.x+vec3(ab.y);
  reflectedLight.indirectDiffuse+=h.d*base*(1.-metalnessFactor)*relief;
  reflectedLight.indirectSpecular+=mix(h.s,h.d,smoothstep(.55,.8,rough))*spec*mix(1.,relief,.6);
}`;

export function tagRough(renderer, scene, camera, geometry, material) {
  if (!material.userData.gbuffer) return;
  material.uniforms.uRough.value = this.userData.rough ?? this.material.roughness ?? 1;
  material.uniformsNeedUpdate = true;
}

export function lit(o) {
  const m = new THREE.MeshStandardMaterial(o);
  m.onBeforeCompile = s => {
    Object.assign(s.uniforms, rays);
    s.fragmentShader = s.fragmentShader.replace("void main() {", `${RT_SAMPLE}\nvoid main() {`).replace("#include <lights_fragment_end>", LIT);
  };
  m.customProgramCacheKey = () => "night-rt";
  return m;
}

export const canvas = (w, h) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return [c, c.getContext("2d")];
};

export function tex(c, o = {}) {
  const t = new THREE.CanvasTexture(c);
  if (!o.data) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (o.repeat) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.repeat.set(...o.repeat);
  }
  return t;
}

export function dice(seed) {
  let s = seed % 2147483647 || 1;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  return { rnd, rr: (a, b) => a + rnd() * (b - a), one: list => list[Math.floor(rnd() * list.length)] };
}

export const mesh = (geo, mat, x = 0, y = 0, z = 0) => {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.onBeforeRender = tagRough;
  return m;
};

export const glow = (color, k = 1) => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), toneMapped: false });

function paintInto(g, { color, rough, metal }) {
  const n = g.attributes.position.count, c = new Float32Array(n * 3), k = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    c.set(color, i * 3);
    k[i * 2] = rough;
    k[i * 2 + 1] = metal;
  }
  g.setAttribute("color", new THREE.BufferAttribute(c, 3));
  g.setAttribute("aRM", new THREE.BufferAttribute(k, 2));
}

function fitInto(g, [x, y, w, h]) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, x + uv.getX(i) * w, y + uv.getY(i) * h);
}

export function bake(group) {
  group.updateMatrixWorld(true);
  const inv = group.matrixWorld.clone().invert(), by = new Map(), gone = [];
  group.traverse(o => {
    if (!o.isMesh || o.isInstancedMesh || o.userData.keep || Array.isArray(o.material)) return;
    for (let p = o; p && p !== group; p = p.parent) if (p.userData.keep) return;
    const { into, paint, rect } = o.material.userData;
    const model = o.material.userData.model;
    let g = o.geometry.index && !model ? o.geometry.toNonIndexed() : o.geometry.clone();
    for (const k of Object.keys(g.attributes)) if (!["position", "normal", "uv", ...(model ? ["color", "aRMW"] : [])].includes(k)) g.deleteAttribute(k);
    g = g.applyMatrix4(inv.clone().multiply(o.matrixWorld));
    g.clearGroups();
    if (paint) paintInto(g, paint);
    if (rect) fitInto(g, rect);
    const mat = into || o.material;
    if (!by.has(mat)) by.set(mat, []);
    by.get(mat).push(g);
    gone.push(o);
  });
  gone.forEach(o => { o.parent.remove(o); o.geometry.dispose(); });
  by.forEach((list, mat) => {
    const geo = mergeGeometries(list);
    list.forEach(g => g.dispose());
    if (!geo) return;
    const m = mesh(geo, mat);
    if (mat.userData.decal) m.layers.set(1);
    group.add(m);
  });
  return group;
}

export const loadImage = async (...sources) => {
  for (const src of sources) {
    if (!src) continue;
    try {
      const img = new window.Image();
      img.crossOrigin = "anonymous";
      img.src = src;
      await img.decode();
      return img;
    } catch (_) { }
  }
  return null;
};

export const shortName = t => t.name.split(/[:,]/)[0];
export const episodesWord = n => {
  const a = n % 10, b = n % 100;
  if (a === 1 && b !== 11) return "серия";
  return a > 1 && a < 5 && (b < 12 || b > 14) ? "серии" : "серий";
};

const WEEKDAY = ["в воскресенье", "в понедельник", "во вторник", "в среду", "в четверг", "в пятницу", "в субботу"];
export function whenText(iso) {
  const d = new Date(iso), day = x => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const n = Math.round((day(d) - day(new Date())) / 864e5);
  const at = d.toLocaleTimeString("ru", { hour: "2-digit", minute: "2-digit" });
  const date = n === 0 ? "сегодня" : n === 1 ? "завтра" : n > 1 && n < 7 ? WEEKDAY[d.getDay()] : d.toLocaleDateString("ru", { day: "numeric", month: "long" });
  return `${date} в ${at}`;
}
