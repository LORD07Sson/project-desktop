import { wearFile } from "./night-cast.js";

const FILES = import.meta.glob("./miya-{winter,spring,summer,autumn,halloween}*.{bin,webp}", { eager: true, query: "?url", import: "default" });
const LEGS = [1633, 1203];
const packs = new Map();

const load = season => {
  const at = end => FILES[`./miya-${season}${end}`];
  return wearFile(at(".bin"), [".webp", "-legs.webp", "-w.webp", "-w-n.webp", "-w-m.webp"].map(at));
};

const patch = (suit, legs) => {
  const c = document.createElement("canvas"), x = c.getContext("2d");
  c.width = suit.naturalWidth;
  c.height = suit.naturalHeight;
  x.drawImage(suit, 0, 0);
  x.drawImage(legs, ...LEGS);
  return c;
};

export async function dress(file, season) {
  if (!FILES[`./miya-${season}.bin`]) return file;
  if (!packs.has(season)) packs.set(season, load(season).catch(() => { packs.delete(season); return null; }));
  const pack = await packs.get(season);
  if (!pack) return file;
  const { a: [suit, ...suitMore], b: [, ...coatMore] } = file.pics, [coat, legs, ...own] = pack.pics;
  return { ...file, hang: pack.hang, meshes: [...file.meshes, ...pack.meshes], pics: { ...file.pics, a: [patch(suit, legs), ...suitMore], b: [coat, ...coatMore], w: own } };
}
