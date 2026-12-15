import * as THREE from "three";
import { looks } from "./night-looks.js";

export const SOFA = { x: -1.65, z: 4.95, yaw: 1.24 };

export const onSofa = (x, z) => ({ x: SOFA.x + Math.cos(SOFA.yaw) * x + Math.sin(SOFA.yaw) * z, z: SOFA.z - Math.sin(SOFA.yaw) * x + Math.cos(SOFA.yaw) * z });

export function sofa(ctx, scene, carpet) {
  const g = new THREE.Group(), look = looks(ctx.season);
  g.add(ctx.kit.make("sofa", { shell: ["#7c3a1c", .42], accent: ["#c9622a", .46], paper: [look.pillow, .86], button: [look.throw, .95], gold: ["#c99a4a", .3, .8], wood: ["#c79a78", .4, 0, 1] }));
  g.position.set(SOFA.x, 0, SOFA.z);
  g.rotation.y = SOFA.yaw;
  scene.add(g);
  carpet.position.set(SOFA.x + 1.35, 0, SOFA.z + .12);
  carpet.rotation.y = -.05;
  const box = (x, y, z, hx, hy, hz, color) => ({ ...onSofa(x, z), y, hx, hy, hz, yaw: SOFA.yaw, color });
  const skin = [.2, .06, .022];
  return { g, coarse: [box(0, .42, .02, 1.03, .34, .47, skin), box(0, .8, -.42, 1, .4, .12, skin)], prims: [box(0, .37, .02, .84, .27, .42, skin), box(0, .78, -.44, .9, .4, .1, skin), box(-.955, .54, .02, .09, .3, .46, skin), box(.955, .54, .02, .09, .3, .46, skin)] };
}
