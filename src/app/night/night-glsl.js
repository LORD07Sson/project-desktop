import { RT_SAMPLE } from "./night-kit.js";

const HASH = "float h(vec2 p){vec3 a=fract(vec3(p.xyx)*.1031);a+=dot(a,a.yzx+33.33);return fract((a.x+a.y)*a.z);}";

export const VS = "varying vec2 vUv;varying vec3 vWp;varying vec3 vWn;void main(){vUv=uv;vec4 w=modelMatrix*vec4(position,1.);vWp=w.xyz;vWn=normalize(mat3(modelMatrix)*normal);gl_Position=projectionMatrix*viewMatrix*w;}";
export const FLAT_VS = "varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}";

export const SCREEN_FS = `
uniform sampler2D tA,tB,tO; uniform vec4 rA,rB; uniform float uT,uMix,uSig,uDim,uKick,uSeed,uHover,uOn; uniform vec3 uTint; uniform vec4 uPic; varying vec2 vUv;
#ifndef FLAT
varying vec3 vWp; varying vec3 vWn;
${RT_SAMPLE}
#endif
${HASH}
vec3 art(vec2 u,float ch){
  vec2 a=(u-.5)*rA.xy+rA.zw; a.x+=sin(uT*.17+uSeed)*(1.-rA.x)*.32; a.y+=sin(uT*.13+uSeed)*(1.-rA.y)*.2;
  vec2 b=(u-.5)*rB.xy+rB.zw; b.y+=sin(uT*.2+uSeed)*(1.-rB.y)*.25; vec2 d=vec2(ch,0.);
  vec3 A=vec3(texture2D(tA,a+d).r,texture2D(tA,a).g,texture2D(tA,a-d).b), B=vec3(texture2D(tB,b+d).r,texture2D(tB,b).g,texture2D(tB,b-d).b);
  return mix(B,A,smoothstep(uMix-.02,uMix+.02,u.x+(h(vec2(floor(u.y*24.),floor(uT*12.)))-.5)*.1));
}
void main(){
  vec2 p=vUv*2.-1.; float mask=1.;
  #ifndef FLAT
  p*=1.+dot(p.yx*p.yx,vec2(.045,.062)); vec2 q=abs(p)-vec2(.86,.82); mask=smoothstep(.02,-.015,length(max(q,0.))+min(max(q.x,q.y),0.)-.14);
  #endif
  float sy=smoothstep(.28,1.,uOn),sx=smoothstep(.02,.36,uOn); vec2 pp=p/vec2(max(sx,.004),max(sy,.007)), u=pp*.5+.5; float inb=step(abs(pp.x),1.12)*step(abs(pp.y),1.12)*step(.015,uOn);
  float bad=pow(clamp(1.-uSig,0.,1.),1.55)*uPic.w, t=floor(uT*24.), ln=floor(u.y*110.);
  float tear=step(1.-.012-bad*.06-uKick*.7,h(vec2(floor(u.y*17.),t+uSeed)));
  float roll=fract(u.y*.9+uT*(.1+bad*.22)+uSeed), bar=smoothstep(.0,.06,roll)*smoothstep(.2,.1,roll);
  u.x+=(h(vec2(ln,t))-.5)*(.0016+bad*.014+uKick*.25)+tear*(h(vec2(t,ln))-.5)*(.018+bad*.045+uKick*.5)+bar*bad*.025;
  u.y+=step(.94,h(vec2(floor(uT*2.),uSeed)))*bad*.1*sin(uT*40.);
  vec3 c=art(u,.0015+bad*.005+uKick*.03);
  float n=h(floor(vUv*vec2(420.,315.))+vec2(t*13.,t*7.)), burst=step(.88,h(vec2(floor(uT*3.),uSeed*3.)))*bad*.28;
  float st=uSig<.01?.74*min(1.,uPic.w+.12):bad*.08+burst*.4; st=clamp(st+bar*bad*.22+uKick*.9,0.,1.);
  float g=dot(c,vec3(.3,.59,.11)); c=mix(c,vec3(g),uSig<.01?.8:bad*.18); c=pow(max(c,0.),vec3(1.04))*1.07+.016;
  c=mix(c,vec3(n*n*1.1),st); c=mix(c,c*(uTint*1.5+.25),.12);
  vec2 ou=pp*.5+.5; ou.x+=(h(vec2(ln,t))-.5)*.004; vec4 o=texture2D(tO,ou); c=mix(c,o.rgb*.86,o.a);
  float gy=dot(c,vec3(.3,.59,.11)); c=uPic.z<.5?max(mix(vec3(gy),c,uPic.y),0.):uPic.z<1.5?vec3(gy*1.04):uPic.z<2.5?gy*vec3(1.5,.82,.2)+vec3(.018,.007,0.):gy*vec3(.3,1.35,.45)+vec3(0.,.014,.004); c*=uPic.x;
  #ifdef FLAT
  c=mix(c,vec3(1.25),(1.-sy)*.9)*inb; gl_FragColor=vec4(c*(1.+uHover*.1),1.);
  #else
  float ay=1.-smoothstep(.2,.45,fwidth(vUv.y)*150.); c*=1.-ay*.2*(1.-sin(vUv.y*3.14159*300.)); float ax=1.-smoothstep(.2,.45,fwidth(vUv.x)*260.); c*=1.+ax*.28*cos(vUv.x*3.14159*520.+vec3(0.,2.1,4.2));
  c=mix(c,vec3(1.25),(1.-sy)*.9)*inb; c*=1.-dot(p,p)*.2; c*=1.02+.08*sin(uT*50.)*bad+uHover*.1;
  vec3 glass=vec3(smoothstep(.6,.0,length(p-vec2(-.52,.6)))*.075)+vec3(.006,.008,.012)*(1.-uOn);
  if(uRT>.5){ vec3 wn=normalize(vWn); RtHit r=rtFetch(vWp,wn); float f=.05+.75*pow(1.-clamp(dot(wn,normalize(cameraPosition-vWp)),0.,1.),5.); glass=r.s*f*1.25+r.d*.004; }
  gl_FragColor=vec4(mix(vec3(.003)+glass*.2,c*uDim+glass,mask),1.);
  #endif
}`;

export const HAZE_FS = `
uniform sampler2D tDiffuse,tHaze; uniform float uK; varying vec2 vUv;
void main(){ vec4 c=texture2D(tDiffuse,vUv); gl_FragColor=vec4(c.rgb+texture2D(tHaze,vUv).rgb*uK,c.a); }`;

export const FINAL_FS = `
uniform sampler2D tDiffuse; uniform float uT,uG,uSoft; uniform vec3 uTint; varying vec2 vUv;
${HASH}
void main(){
  vec2 u=vUv; vec2 c=u-.5; float t=floor(uT*30.); float b=floor(u.y*(8.+h(vec2(t,2.))*26.));
  u.x+=(h(vec2(b,t))-.5)*uG*.22*step(.4,h(vec2(b,t+3.))); float a=dot(c,c)*.0028+uG*.018;
  vec3 k=vec3(texture2D(tDiffuse,u+c*a*2.).r,texture2D(tDiffuse,u).g,texture2D(tDiffuse,u-c*a*2.).b);
  float e=uSoft*smoothstep(.3,.46,abs(c.x)); if(e>.004){ vec2 p=vec2(1.,float(textureSize(tDiffuse,0).x)/float(textureSize(tDiffuse,0).y))*.017*e; vec3 q=vec3(0.); for(int i=0;i<28;i++){ float o=float(i)*2.39996; q+=texture2D(tDiffuse,u+vec2(cos(o),sin(o))*sqrt((float(i)+.5)/28.)*p).rgb; } k=q/28.; }
  float n=h(floor(gl_FragCoord.xy)+t*17.); k+=(n-.5)*(.034+uG*.5);
  k=mix(k,uTint*(.4+n),step(.93,h(vec2(b,t+9.)))*uG*.8);
  k*=1.-dot(c,c)*.7; gl_FragColor=vec4(k,1.);
}`;
