import * as THREE from "three";
import { FullScreenQuad } from "three/examples/jsm/postprocessing/Pass.js";
import { rays } from "./night-kit.js";

const MAX_P = 80;
const MAX_L = 28;
const QUAD_VS = "out vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.,1.);}";

const GBUF_VS = `
out vec3 vP; out vec3 vN; out float vR; in vec3 aRMW;
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
void main(){ vR=aRMW.x;
  mat4 m=modelMatrix; vec3 transformed=position, objectNormal=normal;
  #ifdef USE_INSTANCING
  m=modelMatrix*instanceMatrix;
  #endif
  #include <morphtarget_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <skinning_vertex>
  vec4 w=m*vec4(transformed,1.); vP=w.xyz; vN=normalize(mat3(m)*objectNormal); gl_Position=projectionMatrix*viewMatrix*w;
}`;
const GBUF_FS = `
layout(location=0) out vec4 oP; layout(location=1) out vec4 oN; in vec3 vP; in vec3 vN; in float vR; uniform float uRough;
void main(){ vec3 n=normalize(vN); if(dot(n,cameraPosition-vP)<0.) n=-n; oP=vec4(vP,1.); oN=vec4(n,vR>0.?vR:uRough); }`;

const TRACE_FS = `
precision highp float; precision highp int;
layout(location=0) out vec4 oD; layout(location=1) out vec4 oS; layout(location=2) out vec4 oL; layout(location=3) out vec4 oV;
in vec2 vUv;
uniform sampler2D tP,tN,tPrevP,hD,hS,hL,hV,tAtlas,tWall,tNeon,tBoard;
uniform vec4 P0[${MAX_P}],P1[${MAX_P}],P2[${MAX_P}],P3[${MAX_P}]; uniform int uPN; uniform vec4 uGS[2]; uniform ivec2 uGI[2];
uniform vec4 L0[${MAX_L}],L1[${MAX_L}],L2[${MAX_L}],L3[${MAX_L}]; uniform int uLN;
uniform vec3 uEye,uSunDir,uSun,uSky; uniform vec4 uNeonC,uNeonR; uniform mat4 uPrev; uniform mat4 uInv; uniform int uFrame; uniform float uReset,uRich,uFog,uHist;
const float PI=3.14159265;
uint sd; float rnd(){ sd=sd*747796405u+2891336453u; uint w=((sd>>((sd>>28u)+4u))^sd)*277803737u; return float((w>>22u)^w)/4294967296.; }
float lum(vec3 c){ return dot(c,vec3(.2126,.7152,.0722)); }

struct Hit{ float t; int id; vec3 n; vec3 l; };
const int NONE=-1, FLOOR=-2, WALL=-3;

bool hitPrim(vec3 ro, vec3 rd, int i, float tmax, out float t, out vec3 n, out vec3 lp){
  vec4 a=P0[i], b=P1[i]; vec3 o=ro-a.xyz;
  if(a.w==1.){
    float bb=dot(o,rd), c=dot(o,o)-b.x*b.x, h=bb*bb-c; if(h<0.) return false; t=-bb-sqrt(h); if(t<1e-3||t>tmax) return false;
    lp=o+rd*t; n=lp/b.x; return true;
  }
  float s=b.w, c=sqrt(1.-s*s);
  vec3 lo=vec3(c*o.x-s*o.z,o.y,s*o.x+c*o.z), ld=vec3(c*rd.x-s*rd.z,rd.y,s*rd.x+c*rd.z);
  vec3 iv=1./ld, n0=lo*iv, k=abs(iv)*b.xyz, t1=-n0-k, t2=-n0+k; float tn=max(max(t1.x,t1.y),t1.z), tf=min(min(t2.x,t2.y),t2.z);
  if(tn>tf||tn<1e-3||tn>tmax) return false;
  t=tn; vec3 ln=-sign(ld)*step(t1.yzx,t1)*step(t1.zxy,t1); lp=lo+ld*t; n=vec3(c*ln.x+s*ln.z,ln.y,-s*ln.x+c*ln.z); return true;
}
bool near_(int k, vec3 ro, vec3 rd, float tmax){ if(uGI[k].y<=uGI[k].x) return false; vec3 o=ro-uGS[k].xyz; float b=dot(o,rd), c=dot(o,o)-uGS[k].w*uGS[k].w; return c<=0.||(b<0.&&b*b>=c&&-b-sqrt(b*b-c)<tmax); }
Hit trace(vec3 ro, vec3 rd){
  Hit h; h.t=1e4; h.id=NONE; h.n=vec3(0.); h.l=vec3(0.); float t; vec3 n,l;
  if(rd.y<0.){ t=-ro.y/rd.y; if(t>1e-3&&t<h.t){ h.t=t; h.id=FLOOR; h.n=vec3(0.,1.,0.); } }
  if(rd.z<0.){ t=(-2.3-ro.z)/rd.z; float y=ro.y+rd.y*t; if(t>1e-3&&t<h.t&&y<13.){ h.t=t; h.id=WALL; h.n=vec3(0.,0.,1.); } }
  for(int i=0;i<uPN;i++) if(hitPrim(ro,rd,i,h.t,t,n,l)){ h.t=t; h.id=i; h.n=n; h.l=l; }
  for(int k=0;k<2;k++) if(near_(k,ro,rd,h.t)) for(int i=uGI[k].x;i<uGI[k].y;i++) if(hitPrim(ro,rd,i,h.t,t,n,l)){ h.t=t; h.id=i; h.n=n; h.l=l; }
  return h;
}
bool blocked(vec3 ro, vec3 rd, float tmax){ float t; vec3 n,l; for(int i=0;i<uPN;i++) if(hitPrim(ro,rd,i,tmax,t,n,l)) return true; for(int k=0;k<2;k++) if(near_(k,ro,rd,tmax)) for(int i=uGI[k].x;i<uGI[k].y;i++) if(hitPrim(ro,rd,i,tmax,t,n,l)) return true; return false; }

vec3 lampColor(int i){ vec4 c=L3[i]; return c.w<0.?c.rgb:textureLod(tAtlas,(vec2(mod(c.w,4.),floor(c.w/4.))+.5)/vec2(4.,3.),7.).rgb*c.rgb; }
vec3 lamps(vec3 p, vec3 n, bool flat_, out vec3 dir){
  float sum=0., pick=0.; vec3 best=vec3(0.), bp=p;
  for(int i=0;i<uLN;i++){
    vec3 q=L0[i].xyz+L1[i].xyz*(rnd()*2.-1.)+L2[i].xyz*(rnd()*2.-1.), d=q-p; float r2=dot(d,d)+.02; d/=sqrt(r2);
    vec3 ln=cross(L1[i].xyz,L2[i].xyz); float ar=length(ln); ln/=ar;
    float cs=flat_?.25:max(dot(n,d),0.), cl=L0[i].w>0.?abs(dot(ln,d)):max(-dot(ln,d),0.); if(L1[i].w>0.) cl=pow(cl,L1[i].w);
    vec3 c=lampColor(i)*(cs*cl*ar*4./(PI*r2)); if(flat_&&L1[i].w>100.) c*=.16; float w=lum(c); sum+=w; if(rnd()*sum<w){ best=c; pick=w; bp=q; }
  }
  dir=vec3(0.); if(pick<=0.) return vec3(0.);
  vec3 d=bp-p; float l=length(d); dir=d/l;
  if(blocked(p+n*.004,dir,l-.06)) return vec3(0.);
  return best*(sum/pick);
}
float blinds(vec3 p){
  float k=(17.-p.z)/uSunDir.z; vec3 q=p+uSunDir*k; float x=smoothstep(6.4,6.1,abs(q.x-1.)), y=smoothstep(.0,.3,q.y-3.)*smoothstep(13.6,13.2,q.y);
  float s=fract(q.y*1.35), m=abs(abs(q.x-1.)-2.1); return x*y*smoothstep(.0,.07,s)*smoothstep(.64,.56,s)*smoothstep(.05,.1,m);
}
vec3 sun(vec3 p, vec3 n, bool flat_){
  if(uSun.r+uSun.g+uSun.b<.001) return vec3(0.);
  vec3 j=normalize(uSunDir+(vec3(rnd(),rnd(),rnd())-.5)*.012); float c=flat_?.25:dot(n,j); if(c<=0.) return vec3(0.);
  float b=blinds(p); if(b<.004||blocked(p+n*.004,j,40.)) return vec3(0.); return uSun*c*b;
}
vec3 neonAt(vec3 ro, vec3 rd, float tmax){
  float s=uNeonR.x, c=uNeonR.y; vec3 nn=vec3(s,0.,c); float dn=dot(rd,nn); if(abs(dn)<.01) return vec3(0.);
  float t=dot(uNeonC.xyz-ro,nn)/dn; if(t<.01||t>tmax) return vec3(0.);
  vec3 q=ro+rd*t-uNeonC.xyz; vec2 u=vec2(dot(q,vec3(c,0.,-s))/uNeonR.z,q.y/uNeonR.w)*.5+.5;
  if(u.x<0.||u.y<0.||u.x>1.||u.y>1.) return vec3(0.); vec4 a=texture(tNeon,u); return a.rgb*a.a*uNeonC.w;
}
vec3 skyAt(vec3 ro, vec3 rd){
  if(rd.z<=.01) return vec3(.0015,.001,.0025);
  vec3 q=ro+rd*((17.-ro.z)/rd.z); float in_=smoothstep(6.4,6.2,abs(q.x-1.))*smoothstep(0.,.2,q.y-3.)*smoothstep(13.6,13.4,q.y);
  float s=fract(q.y*1.35), m=abs(abs(q.x-1.)-2.1); return uSky*in_*smoothstep(0.,.05,s)*smoothstep(.64,.6,s)*smoothstep(.05,.08,m)+vec3(.0015,.001,.0025);
}
vec3 shade(vec3 ro, vec3 rd, Hit h, float lod, bool own){
  if(h.id==NONE) return own?skyAt(ro,rd):vec3(.0015,.001,.0025);
  vec3 p=ro+rd*h.t, al;
  if(h.id==FLOOR) al=vec3(.062,.036,.03);
  else if(h.id==WALL) al=textureLod(tWall,vec2(p.x/30.+.5,(p.y+1.9)/15.),lod*.5+1.).rgb;
  else {
    vec4 a=P0[h.id], s=P3[h.id]; al=P2[h.id].rgb;
    if(a.w>=10.&&h.l.z>P1[h.id].z-.002){
      vec2 u=(h.l.xy-s.xy)/s.zw; if(max(abs(u.x),abs(u.y))<1.){
        float k=a.w-10.; vec2 tl=vec2(mod(k,4.),floor(k/4.)); vec2 uv=(tl+clamp(u*.5+.5,.02,.98))/vec2(4.,3.);
        return own?textureLod(tAtlas,uv,min(lod,5.)).rgb*1.15*P2[h.id].w:vec3(.004);
      }
    }
    if(a.w==2.&&h.l.z>P1[h.id].z-.002&&own) return textureLod(tBoard,h.l.xy/P1[h.id].xy*.5+.5,lod).rgb*1.4;
  }
  vec3 d; return al*(lamps(p,h.n,false,d)+sun(p,h.n,false)+vec3(.004,.003,.007));
}
vec3 cosDir(vec3 n){ float a=rnd()*6.2831853, z=rnd()*2.-1., r=sqrt(1.-z*z); return normalize(n+vec3(r*cos(a),r*sin(a),z)*.999); }
vec3 tame(vec3 c, float m){ float l=lum(c); return l>m?c*m/l:c; }

void main(){
  vec4 pp=texture(tP,vUv), nn=texture(tN,vUv); sd=uint(gl_FragCoord.x)*1973u+uint(gl_FragCoord.y)*9277u+uint(uFrame)*26699u+1u; sd=sd*747796405u+2891336453u;
  vec4 f4=uInv*vec4(vUv*2.-1.,1.,1.); vec3 view=normalize(f4.xyz/f4.w-uEye);
  float depth=pp.w>0.?distance(pp.xyz,uEye):40.;
  vec3 D=vec3(0.), S=vec3(0.), Ld=vec3(0.), V=vec3(0.); float Lw=0., hd=0.;
  if(pp.w>0.){
    vec3 p=pp.xyz, n=nn.xyz, dir; float rough=nn.w;
    vec3 a=lamps(p,n,false,dir); D=a; float w=lum(a); Ld=dir*w; Lw=w; vec3 sl=sun(p,n,false); D+=sl; Ld+=uSunDir*lum(sl); Lw+=lum(sl);
    if(uRich>.5){ vec3 gd=cosDir(n); Hit g=trace(p+n*.004,gd); vec3 gi=shade(p+n*.004,gd,g,5.,false); D+=gi; Ld+=gd*lum(gi); Lw+=lum(gi); } else D+=vec3(.006,.005,.01);
    D=tame(D,6.);
    if(rough<.8){
      vec3 v=normalize(p-uEye), r=reflect(v,n); float a2=rough*rough; r=normalize(r+a2*normalize(vec3(rnd(),rnd(),rnd())*2.-1.)*sqrt(rnd())); if(dot(r,n)<.01) r=normalize(r+n*(.02-dot(r,n)));
      Hit h=trace(p+n*.004,r); hd=min(h.t,30.); S=shade(p+n*.004,r,h,clamp(log2(1.+a2*h.t*60.),0.,5.),true)+neonAt(p,r,h.t); S=tame(S,rough>.1?.8:1.2);
    }
  }
  if(uRich>.5&&uFog>0.){ float t=rnd()*min(depth,22.); vec3 q=uEye+view*t, dir; V=(lamps(q,vec3(0.),true,dir)+sun(q,vec3(0.),true)*3.)*min(depth,22.)*uFog; V=tame(V,1.2); }
  vec4 hp=uPrev*vec4(pp.w>0.?pp.xyz:uEye+view*30.,1.); vec2 hu=hp.xy/hp.w*.5+.5; bool ok=uReset<.5&&all(greaterThan(hu,vec2(0.)))&&all(lessThan(hu,vec2(1.)));
  float hist=0.; vec4 pd=vec4(0.),ps=vec4(0.),pl=vec4(0.),pv=vec4(0.);
  if(ok){ pv=texture(hV,hu); if(pp.w>0.&&distance(texture(tPrevP,hu).xyz,pp.xyz)<.012*depth+.02){ pd=texture(hD,hu); pl=texture(hL,hu); hist=pd.w;
      vec4 vp=uPrev*vec4(uEye+view*(depth+hd*(nn.w<.3?1.:0.)),1.); vec2 vu=vp.xy/vp.w*.5+.5; ps=(all(greaterThan(vu,vec2(0.)))&&all(lessThan(vu,vec2(1.))))?texture(hS,vu):texture(hS,hu); } }
  hist=min(hist+1.,uHist); float k=1./hist;
  oD=vec4(mix(pd.rgb,D,k),hist); oS=vec4(mix(ps.rgb,S,max(k,.07)),hd); oL=mix(pl,vec4(Ld,Lw),k); oV=vec4(mix(pv.rgb,V,ok?.05:1.),1.);
}`;

const BLUR_FS = `
precision highp float;
layout(location=0) out vec4 oD; layout(location=1) out vec4 oS; layout(location=2) out vec4 oL; layout(location=3) out vec4 oV;
in vec2 vUv; uniform sampler2D tD,tS,tL,tV,tP,tN; uniform vec3 uEye; uniform float uStep;
float lum(vec3 c){ return dot(c,vec3(.2126,.7152,.0722)); }
void main(){
  ivec2 c=ivec2(gl_FragCoord.xy), m=textureSize(tD,0)-1; vec4 p=texelFetch(tP,c,0), n=texelFetch(tN,c,0), d0=texelFetch(tD,c,0), s0=texelFetch(tS,c,0);
  vec4 D=d0*.25,S=s0*.25,L=texelFetch(tL,c,0)*.25,V=texelFetch(tV,c,0)*.25; float wd=.25,ws=.25,wv=.25; float eye=distance(p.xyz,uEye);
  float rough=n.w; float sharp=clamp(rough*2.2,.05,1.)*clamp(s0.w*.35+.2,.2,1.); float ld=lum(d0.rgb), ls=lum(s0.rgb); float young=1.+6./max(d0.w,1.);
  for(int y=-1;y<=1;y++) for(int x=-1;x<=1;x++){ if(x==0&&y==0) continue;
    ivec2 q=clamp(c+ivec2(x,y)*int(uStep),ivec2(0),m); float g=(x==0||y==0)?.125:.0625; vec4 v=texelFetch(tV,q,0); V+=v*g; wv+=g;
    vec4 pq=texelFetch(tP,q,0), nq=texelFetch(tN,q,0); float geo=p.w*pq.w*pow(max(dot(n.xyz,nq.xyz),0.),32.)*exp(-abs(dot(pq.xyz-p.xyz,n.xyz))/(.006*eye+.004)); if(geo<.001) continue;
    vec4 dq=texelFetch(tD,q,0), sq=texelFetch(tS,q,0);
    float w=g*geo*exp(-abs(lum(dq.rgb)-ld)/(.5*young*(ld+.03))); D+=dq*w; L+=texelFetch(tL,q,0)*w; wd+=w;
    float w2=g*geo*exp(-float(x*x+y*y)*uStep*uStep/(60.*sharp*sharp+.02))*exp(-abs(lum(sq.rgb)-ls)/(.9*(ls+.03)))*exp(-abs(nq.w-n.w)*20.); S+=sq*w2; ws+=w2;
  }
  oD=vec4((D/wd).rgb,d0.w); oS=vec4((S/ws).rgb,s0.w); oL=L/wd; oV=V/wv;
}`;

const vec4s = n => Array.from({ length: n }, () => new THREE.Vector4());

export class RayTracer {
  constructor(renderer, maps) {
    this.renderer = renderer;
    this.frame = 0;
    this.reset = 3;
    this.gmat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: GBUF_VS, fragmentShader: GBUF_FS, uniforms: { uRough: { value: 1 } }, side: THREE.DoubleSide });
    this.gmat.userData.gbuffer = true;
    const v = value => ({ value });
    this.u = {
      tP: v(null), tN: v(null), tPrevP: v(null), hD: v(null), hS: v(null), hL: v(null), hV: v(null), tAtlas: v(maps.atlas), tWall: v(maps.wall), tNeon: v(maps.neon), tBoard: v(maps.board),
      P0: v(vec4s(MAX_P)), P1: v(vec4s(MAX_P)), P2: v(vec4s(MAX_P)), P3: v(vec4s(MAX_P)), uPN: v(0), uGS: v(vec4s(2)), uGI: v([new THREE.Vector2(), new THREE.Vector2()]), L0: v(vec4s(MAX_L)), L1: v(vec4s(MAX_L)), L2: v(vec4s(MAX_L)), L3: v(vec4s(MAX_L)), uLN: v(0),
      uEye: v(new THREE.Vector3()), uSunDir: v(new THREE.Vector3(.2, .4, 1).normalize()), uSun: v(new THREE.Vector3()), uSky: v(new THREE.Vector3()),
      uNeonC: v(new THREE.Vector4()), uNeonR: v(new THREE.Vector4()), uPrev: v(new THREE.Matrix4()), uInv: v(new THREE.Matrix4()), uFrame: v(0), uReset: v(1), uRich: v(1), uFog: v(.02), uHist: v(28),
    };
    this.trace = new FullScreenQuad(new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: QUAD_VS, fragmentShader: TRACE_FS, uniforms: this.u, depthTest: false, depthWrite: false }));
    this.b = { tD: v(null), tS: v(null), tL: v(null), tV: v(null), tP: v(null), tN: v(null), uEye: this.u.uEye, uStep: v(1) };
    this.blur = new FullScreenQuad(new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: QUAD_VS, fragmentShader: BLUR_FS, uniforms: this.b, depthTest: false, depthWrite: false }));
    this.prev = new THREE.Matrix4();
    this.steps = [1, 2, 4];
    const G = { type: THREE.FloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, count: 2 };
    const R = { type: THREE.HalfFloatType, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, count: 4, depthBuffer: false };
    this.g = [0, 1].map(() => new THREE.WebGLRenderTarget(2, 2, G));
    this.h = [0, 1].map(() => new THREE.WebGLRenderTarget(2, 2, R));
    this.f = [0, 1].map(() => new THREE.WebGLRenderTarget(2, 2, R));
  }

  setSize(w, h, fullW, fullH) {
    const a = Math.max(2, Math.round(w)), b = Math.max(2, Math.round(h));
    [...this.g, ...this.h, ...this.f].forEach(t => t.setSize(a, b));
    rays.rtRes.value.set(fullW, fullH);
    this.reset = 3;
  }

  render(scene, camera) {
    const r = this.renderer, u = this.u, i = this.frame & 1, g = this.g[i], gp = this.g[1 - i], out = this.h[i], old = this.h[1 - i];
    const keep = r.getRenderTarget(), mask = camera.layers.mask, bg = scene.background, env = scene.environment, auto = r.shadowMap.autoUpdate;
    camera.updateMatrixWorld();
    const vp = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    camera.layers.set(0);
    scene.overrideMaterial = this.gmat;
    scene.background = null;
    r.setRenderTarget(g);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.render(scene, camera);
    scene.overrideMaterial = null;
    scene.background = bg;
    scene.environment = env;
    r.shadowMap.autoUpdate = auto;
    camera.layers.mask = mask;
    u.tP.value = g.textures[0];
    u.tN.value = g.textures[1];
    u.tPrevP.value = gp.textures[0];
    [u.hD.value, u.hS.value, u.hL.value, u.hV.value] = old.textures;
    u.uEye.value.copy(camera.position);
    u.uPrev.value.copy(this.prev);
    u.uInv.value.copy(vp).invert();
    u.uFrame.value = this.frame % 65536;
    u.uReset.value = this.reset > 0 ? 1 : 0;
    this.reset--;
    r.setRenderTarget(out);
    this.trace.render(r);
    this.b.tP.value = g.textures[0];
    this.b.tN.value = g.textures[1];
    let src = out;
    this.steps.forEach((s, k) => {
      const dst = this.f[k & 1];
      [this.b.tD.value, this.b.tS.value, this.b.tL.value, this.b.tV.value] = src.textures;
      this.b.uStep.value = s;
      r.setRenderTarget(dst);
      this.blur.render(r);
      src = dst;
    });
    [rays.rtD.value, rays.rtS.value, rays.rtL.value, this.fog] = src.textures;
    rays.rtP.value = g.textures[0];
    rays.rtN.value = g.textures[1];
    r.setRenderTarget(keep);
    this.prev.copy(vp);
    this.frame++;
  }

  prims(list, packs = []) {
    const { P0, P1, P2, P3 } = this.u;
    const n = Math.min(MAX_P, list.length);
    for (let i = 0; i < n; i++) {
      const p = list[i];
      P0.value[i].set(p.x, p.y, p.z, p.kind || 0);
      P1.value[i].set(p.hx, p.hy || 0, p.hz || 0, Math.sin(p.yaw || 0));
      P2.value[i].set(...(p.color || [.1, .1, .1]), p.dim ?? 1);
      if (p.screen) P3.value[i].set(...p.screen);
    }
    this.u.uPN.value = packs.length ? packs[0][0] : n;
    for (let k = 0; k < 2; k++) {
      const [a, b] = packs[k] || [0, 0], s = this.u.uGS.value[k].set(0, 0, 0, 0);
      this.u.uGI.value[k].set(a, Math.min(b, n));
      for (let i = a; i < b; i++) { s.x += list[i].x / (b - a); s.y += list[i].y / (b - a); s.z += list[i].z / (b - a); }
      for (let i = a; i < b; i++) { const p = list[i]; s.w = Math.max(s.w, Math.hypot(p.x - s.x, p.y - s.y, p.z - s.z) + Math.hypot(p.hx, p.hy || 0, p.hz || 0)); }
    }
  }

  lamps(list) {
    const { L0, L1, L2, L3 } = this.u, n = Math.min(MAX_L, list.length);
    for (let i = 0; i < n; i++) {
      const l = list[i];
      L0.value[i].set(l.p.x, l.p.y, l.p.z, l.both ? 1 : 0);
      L1.value[i].set(l.u.x, l.u.y, l.u.z, l.spot || 0);
      L2.value[i].set(l.v.x, l.v.y, l.v.z, 0);
      L3.value[i].set(l.c[0], l.c[1], l.c[2], l.tile ?? -1);
    }
    this.u.uLN.value = n;
  }

  dispose() {
    [...this.g, ...this.h, ...this.f].forEach(t => t.dispose());
    this.trace.material.dispose();
    this.blur.material.dispose();
    this.gmat.dispose();
    this.trace.dispose();
    this.blur.dispose();
  }
}
