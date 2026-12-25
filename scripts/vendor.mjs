import { mkdir, copyFile } from "node:fs/promises";
import { dirname } from "node:path";

const files = [
  ["node_modules/three/build/three.module.min.js", "web/vendor/three.module.min.js"],
  ["node_modules/three/examples/jsm/geometries/RoundedBoxGeometry.js", "web/vendor/addons/geometries/RoundedBoxGeometry.js"],
  ["node_modules/three/LICENSE", "web/vendor/THREE-LICENSE.txt"],
  ["node_modules/gsap/gsap-core.js", "web/vendor/gsap-core.js"],
];
for (const [source, target] of files) {
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target);
}
