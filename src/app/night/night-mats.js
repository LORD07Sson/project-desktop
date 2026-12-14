import * as THREE from "three";
import { canvas, tex, lit, dice, DISPLAY, PIXEL } from "./night-kit.js";

const SHEET = 2048;

function speckle() {
  const [c, x] = canvas(256, 256), { rnd } = dice(5), d = x.createImageData(256, 256);
  for (let i = 0; i < d.data.length; i += 4) {
    const v = 128 + (rnd() - .5) * 90;
    d.data.set([v, v, v, 255], i);
  }
  x.putImageData(d, 0, 0);
  return c;
}

function dial() {
  const [c, x] = canvas(256, 256);
  x.translate(128, 128);
  x.textAlign = "center";
  x.textBaseline = "middle";
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * Math.PI * 2 - Math.PI / 2;
    x.fillStyle = "#efe7d6";
    x.font = `700 30px ${PIXEL}`;
    x.fillText(String(i + 1), Math.cos(a) * 106, Math.sin(a) * 106);
    x.save();
    x.rotate(a);
    x.fillRect(80, -2, 9, 4);
    x.restore();
  }
  return c;
}

const STICKERS = [
  ["#d7ff3e", x => { x.font = `70px ${DISPLAY}`; x.fillText("ДАБ", 128, 150); }],
  ["#ff5a1f", x => { x.font = `42px ${DISPLAY}`; x.fillText("НЕ", 128, 108); x.fillText("ТРОГАТЬ", 128, 162); }],
  ["#f6f2ff", x => { for (let i = 0, p = 40; p < 210; i++) { const w = 3 + (i * 7) % 9; x.fillRect(p, 62, w, 96); p += w + 4 + (i * 5) % 6; } x.font = `700 34px ${PIXEL}`; x.fillText("4 607 182", 128, 190); }],
  ["#8a5cff", x => { x.beginPath(); x.arc(128, 136, 62, 0, 7); x.moveTo(74, 100); x.lineTo(70, 40); x.lineTo(112, 78); x.moveTo(182, 100); x.lineTo(186, 40); x.lineTo(144, 78); x.fill(); x.fillStyle = "#8a5cff"; x.fillRect(98, 118, 14, 22); x.fillRect(144, 118, 14, 22); x.fillRect(120, 152, 16, 8); }],
  ["#ff8aa0", x => { x.font = `84px ${DISPLAY}`; x.fillText("REC", 128, 158); }],
  ["#39d7ff", x => { x.beginPath(); for (let i = 0; i < 10; i++) { const r = i % 2 ? 34 : 84, a = i * Math.PI / 5 - Math.PI / 2; x.lineTo(128 + Math.cos(a) * r, 132 + Math.sin(a) * r); } x.fill(); }],
];

function decalSheet() {
  const [c, x] = canvas(SHEET, SHEET), map = tex(c), mat = lit({ map, transparent: true, roughness: .42, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  mat.userData.decal = true;
  const made = new Map();
  let px = 0, py = 0, row = 0;
  return {
    mat,
    add(w, h, draw, key) {
      if (key && made.has(key)) return made.get(key);
      if (px + w + 4 > SHEET) { px = 0; py += row; row = 0; }
      x.save();
      x.beginPath();
      x.rect(px, py, w, h);
      x.clip();
      x.translate(px, py);
      draw(x);
      x.restore();
      const one = new THREE.MeshBasicMaterial();
      one.userData = { into: mat, rect: [px / SHEET, 1 - (py + h) / SHEET, w / SHEET, h / SHEET] };
      px += w + 4;
      row = Math.max(row, h + 4);
      map.needsUpdate = true;
      if (key) made.set(key, one);
      return one;
    },
  };
}

export function materials() {
  const bump = tex(speckle(), { data: true, repeat: [3, 3] });
  const paint = lit({ vertexColors: true, roughness: .38, bumpMap: bump, bumpScale: .3 }), base = paint.onBeforeCompile;
  paint.onBeforeCompile = s => {
    base(s);
    s.vertexShader = s.vertexShader.replace("void main() {", "attribute vec2 aRM; varying vec2 vRM;\nvoid main() {\nvRM=aRM;");
    s.fragmentShader = s.fragmentShader.replace("void main() {", "varying vec2 vRM;\nvoid main() {").replace("#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\nroughnessFactor=vRM.x; metalnessFactor=vRM.y;");
  };
  paint.customProgramCacheKey = () => "night-paint";
  const coat = (color, roughness = .42, metalness = 0) => {
    const m = lit({ color, roughness, metalness, bumpMap: bump, bumpScale: .3 });
    m.userData = { into: paint, paint: { color: m.color.toArray(), rough: roughness, metal: metalness } };
    return m;
  };
  const sheet = decalSheet();
  return {
    sheet,
    red: coat("#97202f", .3),
    violet: coat("#4a3a78", .36),
    rubber: coat("#0f0d13", .76),
    steel: coat("#b4aebd", .36, .4),
    dark: coat("#3c364a", .4, .45),
    chrome: coat("#e6e2ec", .16, .7),
    paper: coat("#d9d2c2", .74),
    strip: new THREE.MeshBasicMaterial({ color: "#ffffff", toneMapped: false }),
    dial: sheet.add(256, 256, x => x.drawImage(dial(), 0, 0)),
    stickers: STICKERS.map(([bg, draw]) => sheet.add(256, 256, x => {
      x.fillStyle = bg;
      x.beginPath();
      x.roundRect(14, 26, 228, 204, 26);
      x.fill();
      x.lineWidth = 10;
      x.strokeStyle = "#f6f2ff";
      x.stroke();
      x.fillStyle = "#0b0810";
      x.textAlign = "center";
      draw(x);
    })),
    plate: (text, fg = "#e9e1cf", bg = "") => sheet.add(256, 64, x => {
      if (bg) { x.fillStyle = bg; x.fillRect(0, 0, 256, 64); }
      let size = 46;
      do x.font = `${size}px ${DISPLAY}`; while (x.measureText(text).width > 240 && (size -= 2) > 8);
      x.fillStyle = fg;
      x.textAlign = "center";
      x.textBaseline = "middle";
      x.fillText(text, 128, 34);
    }, `${text}${fg}${bg}`),
  };
}
