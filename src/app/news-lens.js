const VERT = "attribute vec2 a;void main(){gl_Position=vec4(a,0.,1.);}";
const FRAG = `precision highp float;
uniform sampler2D m;uniform vec2 res,grid,mouse,core;uniform float cell,wave,glow,hot;uniform vec3 tint,deep;
float bump(float x){return exp(-x*x);}
void main(){
  vec2 p=vec2(gl_FragCoord.x,res.y-gl_FragCoord.y);
  vec2 d=p-core;float r=length(d)/res.y;
  float ring=bump((r-wave*1.7)*6.5)*(1.-wave)*step(.001,wave);
  p-=normalize(d+.001)*ring*cell*3.4;
  vec2 g=floor(p/cell),f=fract(p/cell)-.5,at=(g+.5)/grid;
  vec4 s=texture2D(m,at);
  float l=max(max(s.r,s.g),s.b);l=max(0.,l-.02)*1.05;
  vec3 halo=vec3(0.);vec2 px=1./grid,h=p/cell/grid;
  for(int i=0;i<10;i++){float k=float(i)*2.399;halo+=texture2D(m,h+vec2(cos(k),sin(k))*px*(1.2+float(i)*.62)).rgb;}
  halo*=.034;
  float side=abs(at.x-.5)*2.;
  float floorY=at.y+side*side*.16;
  float low=smoothstep(.66,1.16,floorY)*glow;
  vec3 lowC=mix(deep,mix(tint,vec3(1.,.97,.92),smoothstep(.62,1.,low)),smoothstep(.06,.6,low));
  float cur=bump(length((g+.5)*cell-mouse)/(cell*7.))*hot;
  float a=max(max(l,low*.9),max(cur*.2,.012+ring*.2));
  vec3 c=l>.02?mix(lowC,s.rgb/max(max(max(s.r,s.g),s.b),.001),smoothstep(0.,.12,l)):mix(lowC,tint,step(low,.02));
  c=mix(c,vec3(1.),cur*.4*step(.02,l));
  float R=.47*sqrt(a),aa=.75/cell+.02;
  float on=smoothstep(R+aa,R-aa,length(f));
  vec3 o=c*on*mix(.5,1.,a)+halo*(1.-on*.5);
  gl_FragColor=vec4(o,1.);
}`;

const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);

export function createLens(canvas) {
  const gl = canvas.getContext("webgl", { alpha: false, antialias: false, powerPreference: "high-performance" });
  if (!gl) return null;
  const prog = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    gl.attachShader(prog, sh);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const a = gl.getAttribLocation(prog, "a");
  gl.enableVertexAttribArray(a);
  gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
  const u = Object.fromEntries(["res", "grid", "mouse", "core", "cell", "wave", "glow", "hot", "tint", "deep"].map(n => [n, gl.getUniformLocation(prog, n)]));
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

  const mask = document.createElement("canvas");
  const c = mask.getContext("2d");
  const fresh = document.createElement("canvas");
  const ink = fresh.getContext("2d");
  const view = { cols: 0, rows: 0, cell: 8, k: 1 };

  return {
    ink,
    view,
    wipe() { ink.setTransform(1, 0, 0, 1, 0, 0); ink.globalAlpha = 1; ink.clearRect(0, 0, view.cols, view.rows); },
    keep(k) {
      c.globalAlpha = k;
      c.globalCompositeOperation = "destination-out";
      c.fillRect(0, 0, view.cols, view.rows);
      c.globalCompositeOperation = "lighter";
      c.drawImage(fresh, 0, 0);
    },
    size() {
      const [w, h] = [canvas.clientWidth, canvas.clientHeight];
      const k = Math.min(window.devicePixelRatio || 1, 2560 / Math.max(1, w));
      canvas.width = Math.round(w * k);
      canvas.height = Math.round(h * k);
      const cell = Math.max(5.5, Math.min(9, Math.min(w / 150, h / 104)));
      view.k = k;
      view.cell = cell;
      view.cols = Math.ceil(w / cell);
      view.rows = Math.ceil(h / cell);
      mask.width = fresh.width = view.cols;
      mask.height = fresh.height = view.rows;
      gl.viewport(0, 0, canvas.width, canvas.height);
    },
    draw({ mouse, core, wave, glow, hot, tint, deep }) {
      const px = view.cell * view.k;
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, mask);
      gl.uniform2f(u.res, canvas.width, canvas.height);
      gl.uniform2f(u.grid, view.cols, view.rows);
      gl.uniform2f(u.mouse, mouse[0] * view.k, mouse[1] * view.k);
      gl.uniform2f(u.core, core[0] * px, core[1] * px);
      gl.uniform1f(u.cell, px);
      gl.uniform1f(u.wave, wave);
      gl.uniform1f(u.glow, glow);
      gl.uniform1f(u.hot, hot);
      gl.uniform3fv(u.tint, tint);
      gl.uniform3fv(u.deep, deep);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
    free() { gl.getExtension("WEBGL_lose_context")?.loseContext(); },
    rgb,
  };
}
