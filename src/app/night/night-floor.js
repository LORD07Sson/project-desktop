import * as THREE from "three";
import { Reflector } from "three/examples/jsm/objects/Reflector.js";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { canvas, tex, lit, mesh, dice, rays } from "./night-kit.js";
import { looks } from "./night-looks.js";

const TILE = 5.12;
const PX = 2048;

function planks(wood) {
  const [c, x] = canvas(PX, PX), [d, y] = canvas(PX / 2, PX / 2), { rnd, rr } = dice(77), rows = 16, h = PX / rows, k = PX / TILE;
  y.fillStyle = "#808080";
  y.fillRect(0, 0, PX / 2, PX / 2);
  for (let r = 0; r < rows; r++) {
    let at = -rr(0, 2) * k;
    const end = at + PX;
    while (at < end - 1) {
      let w = rr(1.5, 2.7) * k;
      if (end - at - w < 1.2 * k) w = end - at;
      const sw = Math.min(wood.width - 4, 190), sh = Math.min(wood.height - 8, sw * w / h), sx = rr(2, wood.width - sw - 2), sy = rr(2, wood.height - sh - 2), tone = rr(.78, 1.12), warm = rr(-6, 6), flip = rnd() > .5 ? 1 : -1, gloss = rr(96, 168);
      for (const o of [0, PX]) {
        if (at + o > PX || at + o + w < 0) continue;
        x.save();
        x.translate(at + o + w / 2, r * h + h / 2);
        x.rotate(Math.PI / 2);
        x.scale(flip, 1);
        x.drawImage(wood, sx, sy, sw, sh, -h / 2, -w / 2, h, w);
        x.restore();
        x.fillStyle = tone < 1 ? `rgba(10,6,12,${(1 - tone) * 1.5})` : `rgba(255,214,${170 + warm * 4},${(tone - 1) * .6})`;
        x.fillRect(at + o, r * h, w, h);
        x.fillStyle = "rgba(255,226,190,.1)";
        x.fillRect(at + o, r * h + 3, w, 2);
        x.fillStyle = "rgba(4,2,4,.82)";
        x.fillRect(at + o, r * h, w, 3);
        x.fillRect(at + o, r * h, 3, h);
        y.fillStyle = `rgb(${gloss},${gloss},${gloss})`;
        y.fillRect((at + o) / 2, r * h / 2, w / 2, h / 2);
        y.fillStyle = "#000";
        y.fillRect((at + o) / 2, r * h / 2, w / 2, 1.5);
        y.fillRect((at + o) / 2, r * h / 2, 1.5, h / 2);
      }
      at += w;
    }
  }
  for (let i = 0; i < 900; i++) { y.fillStyle = `rgba(${rnd() > .5 ? "255,255,255" : "0,0,0"},${rr(.02, .08)})`; y.fillRect(rnd() * PX / 2, rnd() * PX / 2, rr(20, 160), rr(.5, 2)); }
  for (let i = 0; i < 40; i++) { const a = rnd() * PX / 2, b = rnd() * PX / 2, r = rr(30, 110), g = y.createRadialGradient(a, b, 1, a, b, r); g.addColorStop(0, "rgba(0,0,0,.28)"); g.addColorStop(1, "rgba(0,0,0,0)"); y.fillStyle = g; y.fillRect(a - r, b - r, r * 2, r * 2); }
  return [tex(c, { repeat: [1, 1] }), tex(d, { data: true, repeat: [1, 1] })];
}

function weave([base, trim, dark, gold, field, bead, light]) {
  const W = 1024, H = 640, [c, x] = canvas(W, H), { rnd, rr } = dice(19), box = (i, col) => { x.fillStyle = col; x.fillRect(i, i, W - i * 2, H - i * 2); };
  box(0, base);
  box(16, trim);
  box(26, dark);
  box(70, gold);
  box(78, field);
  const gem = (a, b, r, col) => { x.fillStyle = col; x.beginPath(); x.moveTo(a, b - r); x.lineTo(a + r * 1.15, b); x.lineTo(a, b + r); x.lineTo(a - r * 1.15, b); x.fill(); };
  for (let i = 0; i < 22; i++) for (const b of [48, H - 48]) { gem(52 + i * 43.8, b, 15, i % 2 ? trim : bead); gem(52 + i * 43.8, b, 6, light); }
  for (let i = 1; i < 13; i++) for (const a of [48, W - 48]) { gem(a, 48 + i * 41.9, 14, i % 2 ? bead : trim); gem(a, 48 + i * 41.9, 6, light); }
  for (const [a, r] of [[W / 2, 208], [W / 2 - 290, 122], [W / 2 + 290, 122]]) [[trim, 1], [dark, .9], [bead, .76], [gold, .52], [dark, .44], [trim, .26], [light, .1]].forEach(([col, k]) => gem(a, H / 2, r * k, col));
  for (let i = 0; i < W * H / 26; i++) { x.fillStyle = `rgba(${rnd() > .5 ? "255,236,214" : "10,4,16"},${rr(.03, .16)})`; x.fillRect(Math.floor(rnd() * W), Math.floor(rnd() * H), rr(2, 6), 1); }
  x.fillStyle = "rgba(0,0,0,.07)";
  for (let j = 0; j < H; j += 3) x.fillRect(0, j, W, 1);
  return tex(c);
}

export function floor(ctx, scene) {
  const { rug } = looks(ctx.season), [map, gloss] = planks(ctx.kit.wood), [wetC, wetX] = canvas(256, 256);
  wetX.fillStyle = "#000";
  wetX.fillRect(0, 0, 256, 256);
  const wetTex = tex(wetC, { data: true });
  let dryT = 0;
  const own = { tGloss: { value: gloss }, tMirror: { value: null }, tWet: { value: wetTex }, uMirM: { value: new THREE.Matrix4() }, uShine: { value: 0 } };
  const m = lit({ map, roughness: 1 }), base = m.onBeforeCompile;
  m.onBeforeCompile = s => {
    base(s);
    Object.assign(s.uniforms, own);
    s.fragmentShader = s.fragmentShader.replace("void main() {", "uniform sampler2D tGloss,tMirror,tWet; uniform mat4 uMirM; uniform float uShine;\nvoid main() {")
      .replace("#include <opaque_fragment>", `
        vec2 wu=vec2((wp.x+2.4)/6.4,(wp.z-1.4)/4.4);
        float wet=step(0.,wu.x)*step(wu.x,1.)*step(0.,wu.y)*step(wu.y,1.)*texture2D(tWet,clamp(wu,0.,1.)).r;
        outgoingLight*=mix(1.,.86,wet*.72);
        if(uShine>0.){
          vec4 q=uMirM*vec4(wp,1.); vec2 u=q.xy/q.w; float g=texture2D(tGloss,vMapUv).r, gw=mix(g,min(1.,g+.34),wet), f=pow(1.-clamp(normalize(cameraPosition-wp).y,0.,1.),4.), l=mix(3.2,mix(1.2,.68,wet),gw); vec2 px=1./vec2(textureSize(tMirror,0)); vec3 r=vec3(0.); float sum=0.;
          u.x+=(g-.5)*.004;
          for(int i=-3;i<=3;i++){ float w=1.-abs(float(i))*.22; r+=textureLod(tMirror,clamp(u+vec2(float(i&1)*1.5-.75,float(i))*px*exp2(l)*.75,.002,.998),l).rgb*w; sum+=w; }
          outgoingLight+=min(r/sum,vec3(2.4))*(.035+.52*f)*(1.+wet*.46)*smoothstep(.0,.35,gw)*uShine;
        }
        #include <opaque_fragment>`);
  };
  m.customProgramCacheKey = () => "night-planks";
  const geo = new THREE.PlaneGeometry(50, 24);
  for (let i = 0, uv = geo.attributes.uv; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 50 / TILE, uv.getY(i) * 24 / TILE);
  const f = mesh(geo, m, 0, 0, 9);
  f.rotation.x = -Math.PI / 2;
  f.userData.rough = 1;
  scene.add(f);

  const r = new Reflector(new THREE.PlaneGeometry(1, 1), { textureWidth: 960, textureHeight: 516, clipBias: .0003 }), back = new THREE.Matrix4(), view = new THREE.Matrix4();
  const target = r.getRenderTarget();
  target.texture.generateMipmaps = true;
  target.texture.minFilter = THREE.LinearMipmapLinearFilter;
  r.rotation.x = -Math.PI / 2;
  r.updateMatrixWorld();
  back.copy(r.matrixWorld).invert();
  own.tMirror.value = target.texture;

  const carpet = new THREE.Group(), pile = mesh(new RoundedBoxGeometry(4.5, .034, 2.8, 2, .014), lit({ color: rug[0], roughness: 1 }), 0, .013, 0), top = mesh(new THREE.PlaneGeometry(4.46, 2.76), lit({ map: weave(rug), roughness: 1 }), 0, .0315, 0);
  top.rotation.x = -Math.PI / 2;
  const fringe = new THREE.InstancedMesh(new THREE.CylinderGeometry(.006, .003, .13, 5), lit({ color: "#d8c7a0", roughness: 1 }), 148), o = new THREE.Object3D(), { rr } = dice(5);
  for (let i = 0; i < 148; i++) { const s = i < 74 ? -1 : 1; o.position.set(s * 2.31, .008, -1.36 + (i % 74) * .0372); o.rotation.set(rr(-.2, .2), rr(-.25, .25), Math.PI / 2 + rr(-.04, .04)); o.updateMatrix(); fringe.setMatrixAt(i, o.matrix); }
  fringe.userData.rough = 1;
  fringe.onBeforeRender = pile.onBeforeRender;
  carpet.add(pile, top, fringe);
  scene.add(carpet);

  let n = 0;
  return {
    carpet, every: 1,
    wet(x, z, rad = .34, k = .16) {
      const u = (x + 2.4) / 6.4, v = (z - 1.4) / 4.4;
      if (u < -.05 || u > 1.05 || v < -.05 || v > 1.05) return;
      const cx = u * 256, cy = (1 - v) * 256, pr = rad / 6.4 * 256, gr = wetX.createRadialGradient(cx, cy, pr * .15, cx, cy, pr);
      gr.addColorStop(0, `rgba(255,255,255,${k})`);
      gr.addColorStop(.65, `rgba(255,255,255,${k * .55})`);
      gr.addColorStop(1, "rgba(255,255,255,0)");
      wetX.fillStyle = gr;
      wetX.fillRect(cx - pr, cy - pr, pr * 2, pr * 2);
      wetTex.needsUpdate = true;
    },
    dry(dt) {
      if ((dryT += dt) < .35) return;
      dryT = 0;
      wetX.fillStyle = "rgba(0,0,0,0.016)";
      wetX.fillRect(0, 0, 256, 256);
      wetTex.needsUpdate = true;
    },
    size(w, h) { target.setSize(Math.max(64, Math.round(w)), Math.max(64, Math.round(h))); },
    render(renderer, cam, lazy) {
      own.uShine.value = this.every ? 1 : 0;
      if (!this.every || n++ % (this.every + (lazy ? 1 : 0))) return;
      const eye = r.getReflectionCamera(cam);
      eye.layers.enable(1);
      f.visible = false;
      rays.uMir.value = 1;
      rays.uMirVP.value.copy(view.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
      r.onBeforeRender(renderer, scene, cam);
      rays.uMir.value = 0;
      f.visible = true;
      own.uMirM.value.multiplyMatrices(r.material.uniforms.textureMatrix.value, back);
    },
    dispose() { r.dispose?.(); target.dispose(); gloss.dispose(); wetTex.dispose(); r.geometry.dispose(); r.material.dispose(); },
  };
}
